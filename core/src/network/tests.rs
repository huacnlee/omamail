use super::*;
use crate::{
    auth,
    credentials::{CredentialKey, CredentialStore, Error, Secret},
    mail::tests::{account_fixture, isolated},
    providers::gmail_http,
    test_support::{http, peers::ScriptedHttpsPeer, tls},
};
use serde_json::json;
use std::sync::{Arc, OnceLock};
use tokio::{io::AsyncWriteExt, net::TcpStream};

// Only the isolated child installs this resolver and trust root. Even a
// regression that connects directly lands at an observed loopback peer.
static ORIGIN: OnceLock<SocketAddr> = OnceLock::new();

pub(super) fn local_peers(mut builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    if let Some(origin) = ORIGIN.get() {
        let ca = std::fs::read(tls::testdata("proxy-test-ca.pem")).unwrap();
        builder = builder.add_root_certificate(reqwest::Certificate::from_pem(&ca).unwrap());
        for host in [
            "oauth2.googleapis.com",
            "gmail.googleapis.com",
            "login.microsoftonline.com",
        ] {
            builder = builder.resolve(host, *origin);
        }
    }
    builder
}

#[test]
fn only_explicit_loopback_http_endpoints_are_saved() {
    assert_eq!(
        Route::new(" http://[::1]:80/ ").unwrap().proxy,
        "http://[::1]:80"
    );
    assert_eq!(
        Route::new("http://127.0.0.2:65535").unwrap().proxy,
        "http://127.0.0.2:65535"
    );
    for bad in [
        "http://127.0.0.1",
        "http://127.0.0.1:0",
        "http://127.0.0.1:65536",
        "socks5://127.0.0.1:1080",
        "https://127.0.0.1:7890",
        "http://proxy.test:80",
        "http://192.168.1.1:80",
        "http://0.0.0.0:80",
        "http://[::]:80",
        "http://[::1%2]:80",
        "http://user:secret@127.0.0.1:80",
        "http://@127.0.0.1:80",
        "http://127.0.0.1:80/x",
        "http://127.0.0.1:80?",
        "http://127.0.0.1:80#",
        "http://127.0.0.1:80\r\n",
        "http://127.0.0.1:80\0",
        "http://127.0.0.1:80/../",
        "http://127.0.0.1:80\\",
    ] {
        assert_eq!(Route::new(bad).err(), Some(INVALID));
    }
}

#[test]
fn failed_saves_preserve_the_route_and_invalid_storage_fails_closed() {
    if isolated() {
        return;
    }
    let fixture = account_fixture(json!({"version":1,"accounts":[]}));
    let file = fixture.config.join("omamail").join("network.json");
    assert_eq!(proxy_settings().unwrap()["proxy"], "");
    assert!(!file.exists());
    let valid = "http://127.0.0.1:7890";
    save_proxy(valid).unwrap();
    assert_eq!(save_proxy("http://remote.test:7890"), Err(INVALID));
    assert_eq!(
        Route::load(NetworkFile::open().unwrap()).unwrap().proxy,
        valid
    );
    assert_eq!(proxy_settings().unwrap()["proxy"], valid);
    assert_eq!(proxy_settings().unwrap()["legacyGmailProxy"], false);
    // An old address-only configuration keeps its behavior across a save and restart.
    app_config::write_network(&json!({"proxy":valid}).to_string()).unwrap();
    assert_eq!(proxy_settings().unwrap()["legacyGmailProxy"], true);
    save_proxy(valid).unwrap();
    assert!(
        Route::load(NetworkFile::open().unwrap())
            .unwrap()
            .legacy_gmail_proxy
    );
    app_config::write_network(&json!({"proxy":valid, "legacyGmailProxy":null}).to_string())
        .unwrap();
    assert_eq!(gmail_client(ProxyMode::Inherit).err(), Some(UNAVAILABLE));
    save_proxy(valid).unwrap();
    assert_eq!(proxy_settings().unwrap()["legacyGmailProxy"], false);
    // An unsafe replacement cannot silently turn an existing proxy into a direct route.
    std::fs::rename(&file, file.with_extension("bak")).unwrap();
    std::fs::create_dir(&file).unwrap();
    assert!(save_proxy("").is_err());
    assert_eq!(proxy_settings().err(), Some(UNAVAILABLE));
    std::fs::remove_dir(&file).unwrap();
    std::fs::rename(file.with_extension("bak"), &file).unwrap();
    assert_eq!(proxy_settings().unwrap()["proxy"], valid);
    app_config::write_network(r#"{"proxy":"http://remote.test:80"}"#).unwrap();

    assert_eq!(
        gmail_client(ProxyMode::Inherit).err(),
        Some("proxy_config_unavailable")
    );
    save_proxy(valid).unwrap();
    assert_eq!(proxy_settings().unwrap()["legacyGmailProxy"], false);
    assert!(
        !gmail_client(ProxyMode::Inherit).unwrap().1,
        "repair cannot opt other mailboxes in"
    );
    save_proxy("").unwrap();
    assert_eq!(Route::load(NetworkFile::open().unwrap()).unwrap().proxy, "");
}

struct Proxy {
    url: String,
    hosts: Arc<Mutex<Vec<String>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Proxy {
    async fn start(origin: SocketAddr) -> Self {
        let (listener, port) = tls::bind().await;
        let hosts = Arc::new(Mutex::new(Vec::new()));
        let seen = hosts.clone();
        let task = tokio::spawn(async move {
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let request = http::read_request(&mut socket).await.unwrap().unwrap();
                assert_eq!(request.method, "CONNECT");
                assert!(request.body.is_empty() && request.header("authorization").is_none());
                seen.lock().unwrap().push(request.path);
                let mut peer = TcpStream::connect(origin).await.unwrap();
                socket
                    .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                    .await
                    .unwrap();
                tokio::io::copy_bidirectional(&mut socket, &mut peer)
                    .await
                    .unwrap();
            }
        });
        Self {
            url: format!("http://127.0.0.1:{port}"),
            hosts,
            task,
        }
    }

    fn hosts(&self) -> Vec<String> {
        self.hosts.lock().unwrap().clone()
    }
}

struct LoginStore;
impl CredentialStore for LoginStore {
    fn get(&self, key: &CredentialKey) -> Result<Secret, Error> {
        assert!(matches!(
            key.account_id.as_str(),
            "direct@example.test" | "via@example.test"
        ));
        Secret::new(b"fixture-refresh".to_vec())
    }
    fn put(&self, key: &CredentialKey, secret: &[u8]) -> Result<(), Error> {
        assert!(matches!(
            key.account_id.as_str(),
            "direct@example.test" | "via@example.test"
        ));
        assert_eq!(secret, b"synthetic-refresh");
        Ok(())
    }
    fn delete(&self, _: &CredentialKey) -> Result<(), Error> {
        panic!("unexpected delete")
    }
}

// Exercise a separate settings process while this one owns a live pool.
fn save_in_another_process(root: &std::path::Path, value: &str) {
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            std::thread::current().name().unwrap(),
            "--nocapture",
        ])
        .env("OMAMAIL_PROXY_TEST_ROOT", root)
        .env("OMAMAIL_PROXY_TEST_VALUE", value)
        .output()
        .unwrap();
    assert!(
        result.status.success() && String::from_utf8_lossy(&result.stdout).contains("1 passed"),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}

async fn sign_in(session: &auth::Session, peer: &ScriptedHttpsPeer, use_proxy: bool, email: &str) {
    let scopes = [
        "gmail.modify",
        "gmail.send",
        "calendar.events",
        "calendar.calendarlist.readonly",
    ]
    .map(|scope| format!("https://www.googleapis.com/auth/{scope}"));
    let (_, port) = tls::bind().await;
    let flow = session.call("auth.begin", &json!({"clientId":"test","clientSecret":"synthetic","loginHint":"","scopes":scopes,"port":port,"useProxy":use_proxy})).await.unwrap();
    let url = reqwest::Url::parse(flow["url"].as_str().unwrap()).unwrap();
    let state = url.query_pairs().find(|(k, _)| k == "state").unwrap().1;
    let grant = json!({"access_token": "synthetic-access", "refresh_token": "synthetic-refresh", "scope": scopes.join(" ")});
    peer.responses(
        json!([{"body":grant.to_string()}, {"body":json!({"emailAddress":email}).to_string()}]),
    );
    let mut callback = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    callback.write_all(format!("GET /oauth2callback?code=synthetic&state={state} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").as_bytes()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let reply = session
                .call("auth.poll", &json!({"id":flow["id"]}))
                .await
                .unwrap();
            if reply["pending"] != true {
                assert_eq!(reply["profile"]["emailAddress"], email);
                assert!(!reply.to_string().contains("synthetic-refresh"));
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    assert!(
        peer.requests()[0]["body"]
            .as_str()
            .unwrap()
            .contains("grant_type=authorization_code")
    );
}

#[tokio::test]
async fn google_uses_the_saved_proxy_across_login_refresh_reads_and_sends() {
    if isolated() {
        return;
    }
    if let Some(root) = std::env::var_os("OMAMAIL_PROXY_TEST_ROOT") {
        let root = std::path::PathBuf::from(root);
        let dirs = crate::platform::dirs::AppDirs::from_roots(
            root.join("config"),
            root.join("cache"),
            root.join("state"),
            root.join("runtime"),
            root.join("downloads"),
        )
        .unwrap();
        let _dirs = crate::platform::dirs::install_test_override(dirs, root.join("home")).unwrap();
        save_proxy(&std::env::var("OMAMAIL_PROXY_TEST_VALUE").unwrap()).unwrap();
        return;
    }
    let fixture = account_fixture(json!({"version":1,"accounts":[
        {"provider":"gmail","email":"direct@example.test","useProxy":false},
        {"provider":"gmail","email":"via@example.test","useProxy":true}
    ]}));
    app_config::write("credentials.json", r#"{"installed":{"client_id":"123-fixture.apps.googleusercontent.com","client_secret":"synthetic"}}"#).unwrap();
    let peer =
        ScriptedHttpsPeer::with_tls(tls::config("proxy-test-server.pem", "server-key.pem")).await;
    let origin = SocketAddr::from(([127, 0, 0, 1], peer.port));
    ORIGIN.set(origin).unwrap();
    let a = Proxy::start(origin).await;
    let b = Proxy::start(origin).await;
    save_proxy(&a.url).unwrap();
    let session = auth::Session::default();
    let _store = crate::credentials::tests::isolated_store(LoginStore);
    sign_in(&session, &peer, false, "direct@example.test").await;
    assert!(
        a.hosts().is_empty(),
        "direct sign-in never contacted the configured proxy"
    );
    sign_in(&session, &peer, true, "via@example.test").await;
    assert_eq!(
        a.hosts(),
        ["oauth2.googleapis.com:443", "gmail.googleapis.com:443"]
    );

    save_in_another_process(&fixture.root, &b.url);
    peer.responses(json!([{"body":"{}"},{"body":"{}"},{"body":"{}"},{"body":"{}"},{"body":"{}"}]));
    gmail_http::refresh_with_proxy(ProxyMode::Required, "id", "secret", "synthetic")
        .await
        .unwrap();
    gmail_http::get_with_proxy(ProxyMode::Required, &["profile"], &[], "synthetic")
        .await
        .unwrap();
    gmail_http::write_with_proxy(
        ProxyMode::Required,
        reqwest::Method::POST,
        &["messages", "send"],
        Some(&json!({"raw":"eA"})),
        "synthetic",
    )
    .await
    .unwrap();
    for provider in ["gmail", "outlook"] {
        session
            .call(
                "auth.form",
                &json!({"provider":provider,"endpoint":"token","body":"code=synthetic"}),
            )
            .await
            .unwrap();
    }
    assert_eq!(a.hosts().len(), 2);
    assert_eq!(
        b.hosts(),
        [
            "oauth2.googleapis.com:443",
            "gmail.googleapis.com:443",
            "gmail.googleapis.com:443"
        ]
    );
    let requests = peer.requests();
    assert!(
        requests[0]["body"]
            .as_str()
            .unwrap()
            .contains("grant_type=refresh_token")
    );
    assert_eq!(requests[1]["path"], "/gmail/v1/users/me/profile");
    assert_eq!(requests[2]["path"], "/gmail/v1/users/me/messages/send");
    assert_eq!(requests[4]["host"], "login.microsoftonline.com");

    // Use the normal account-aware API for both accounts, including refresh.
    // A transport selected from the active UI mailbox would mix their routes.
    let gmail = crate::providers::gmail::Session::default();
    let token = json!({"access_token":"dummy","expires_in":3600}).to_string();
    let before = b.hosts().len();
    for (account, extra_tunnels) in [("direct@example.test", 0), ("via@example.test", 2)] {
        peer.responses(json!([{"body":token},{"body":"{}"}]));
        gmail
            .call("gmail.profile", &json!({"accountId":account}))
            .await
            .unwrap();
        assert_eq!(b.hosts().len(), before + extra_tunnels);
        let requests = peer.requests();
        assert_eq!(requests[0]["host"], "oauth2.googleapis.com");
        assert_eq!(requests[1]["path"], "/gmail/v1/users/me/profile");
    }
    // Both the outbox entry point and queued label writes resolve the owning
    // account at dispatch, including after its preference changes on disk.
    for (account, tunnels) in [("via@example.test", 2), ("direct@example.test", 0)] {
        let before = b.hosts().len();
        peer.responses(json!([{"body":"{}"},{"body":"{}"}]));
        gmail
            .send_queued(
                &json!({"accountId":account,"raw":"eA"}),
                &mut Default::default(),
            )
            .await
            .unwrap();
        gmail.call_settled("gmail.modify", &json!({"accountId":account,"id":"m1","addLabelIds":["STARRED"],"removeLabelIds":[]})).await.unwrap();
        assert_eq!(b.hosts().len(), before + tunnels);
        let requests = peer.requests();
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0]["path"], "/gmail/v1/users/me/messages/send");
        assert_eq!(requests[1]["path"], "/gmail/v1/users/me/messages/m1/modify");
    }
    let saved = crate::account::call("accounts.read", &json!({})).unwrap();
    let mut registry = saved["registry"].clone();
    registry["accounts"][0]["useProxy"] = json!(true);
    crate::account::call(
        "accounts.save",
        &json!({"registry":registry,"revision":saved["revision"]}),
    )
    .unwrap();
    let before = b.hosts().len();
    peer.responses(json!([{"body":"{}"}]));
    gmail
        .call("gmail.profile", &json!({"accountId":"direct@example.test"}))
        .await
        .unwrap();
    assert_eq!(
        b.hosts().len(),
        before + 1,
        "an existing session uses the new mailbox choice"
    );
    let saved = crate::account::call("accounts.read", &json!({})).unwrap();
    let mut registry = saved["registry"].clone();
    registry["accounts"][0]["useProxy"] = json!(null);
    crate::account::call(
        "accounts.save",
        &json!({"registry":registry,"revision":saved["revision"]}),
    )
    .unwrap();
    let seen = b.hosts();
    assert_eq!(
        gmail
            .call("gmail.profile", &json!({"accountId":"direct@example.test"}))
            .await,
        Err("gmail_proxy_choice_invalid")
    );
    assert_eq!(peer.requests().len(), 1);
    assert_eq!(b.hosts(), seen);
    b.task.abort();
    let _ = b.task.await;
    let failed = gmail_http::write_with_proxy(
        ProxyMode::Required,
        reqwest::Method::POST,
        &["messages", "send"],
        None,
        "synthetic",
    )
    .await;
    assert_eq!(failed, Err("gmail_proxy_unavailable"));
    assert_eq!(peer.requests().len(), 1, "no direct fallback");
    save_in_another_process(&fixture.root, "");
    assert_eq!(peer.requests().len(), 1, "saving must not replay the send");
    assert_eq!(
        gmail
            .call("gmail.profile", &json!({"accountId":"via@example.test"}))
            .await,
        Err("gmail_proxy_missing")
    );
    assert_eq!(
        peer.requests().len(),
        1,
        "an enabled mailbox cannot fall back to direct"
    );
    peer.responses(json!([{"body":"{}"}]));
    gmail_http::get_with_proxy(ProxyMode::Inherit, &["messages"], &[], "synthetic")
        .await
        .unwrap();
    assert_eq!(peer.requests().len(), 1);
    assert_eq!(a.hosts().len(), 2);
    a.task.abort();
}
