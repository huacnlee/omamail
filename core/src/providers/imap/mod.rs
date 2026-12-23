//! Native asynchronous IMAP and SMTP. Credentials never cross a process boundary.
mod cancel;
mod identity;
pub(crate) mod idle;
mod mutation;
mod read;
use super::SendPhase;
use base64::{Engine, engine::general_purpose::STANDARD};
pub(crate) use identity::message_id;
use identity::{format_id, select, select_current};
use serde_json::{Value, json};
use std::{
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    net::TcpStream,
};
use tokio_rustls::{
    TlsConnector,
    rustls::{ClientConfig, RootCertStore, pki_types::ServerName},
};
const LIMIT: usize = 32 * 1024 * 1024;
/// How long one reply may take: the command is written, then read to its
/// tagged completion. A hang guard, not a speed test — a 4 096-UID date batch
/// is a quarter of a megabyte, and a server that charges a second a round trip
/// is still working.
const COMMAND_BUDGET: Duration = Duration::from_secs(30);
/// How long one `imap.*` call may take. A call is a conversation — connect,
/// login, SELECT, then one command per 4 096-UID window — so its cost is the
/// server's per-command cost multiplied by the mailbox's size. Yahoo charges
/// roughly half a second per command and a 10 000-message INBOX costs nine of
/// them; a loaded server multiplies that. The budget has to clear the honest
/// worst case, because what it exists to stop is a call that never ends.
/// `ui/backend/Backend.qml` holds the matching frame deadline, so the process
/// is not killed while a slow server is still answering.
const CALL_BUDGET: Duration = Duration::from_secs(120);
type Result<T> = std::result::Result<T, &'static str>;
trait Socket: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Socket for T {}
type Wire = BufReader<Box<dyn Socket>>;
struct Idle {
    key: String,
    wire: Wire,
    since: Instant,
}
static POOL: OnceLock<tokio::sync::Mutex<Vec<Idle>>> = OnceLock::new();
async fn acquire(p: &Value) -> Result<(Wire, String)> {
    let key = serde_json::to_string(&json!([p["settings"], p["credential"], p["oauth"]]))
        .map_err(|_| "invalid_params")?;
    {
        let mut pool = POOL.get_or_init(Default::default).lock().await;
        pool.retain(|entry| entry.since.elapsed() < Duration::from_secs(45));
        if let Some(index) = pool.iter().position(|entry| entry.key == key) {
            return Ok((pool.swap_remove(index).wire, key));
        }
    }
    let mut wire = connect(&p["settings"], false).await?;
    login(&mut wire, p).await?;
    // Capabilities are negotiated afresh after authentication/TLS, and ID is
    // sent once on this connection before any mailbox can be selected.
    let capabilities = command(&mut wire, "CAPABILITY").await?;
    if advertises(&capabilities, "ID") {
        command(&mut wire, "ID (\"name\" \"Omamail\")").await?;
    }
    Ok((wire, key))
}
fn advertises(response: &[u8], capability: &str) -> bool {
    response.split(|b| *b == b'\n').any(|line| {
        let mut words = line
            .split(|b| b.is_ascii_whitespace())
            .filter(|word| !word.is_empty());
        words.next() == Some(b"*".as_slice())
            && words
                .next()
                .is_some_and(|word| word.eq_ignore_ascii_case(b"CAPABILITY"))
            && words.any(|word| word.eq_ignore_ascii_case(capability.as_bytes()))
    })
}
async fn release(wire: Wire, key: String) {
    let mut pool = POOL.get_or_init(Default::default).lock().await;
    if pool.len() < 32 {
        pool.push(Idle {
            key,
            wire,
            since: Instant::now(),
        });
    }
}
fn string<'a>(p: &'a Value, key: &str) -> Result<&'a str> {
    p.get(key).and_then(Value::as_str).ok_or("invalid_params")
}
fn safe(s: &str) -> bool {
    !s.bytes().any(|b| b < 32 || b == 127)
}
fn quote(s: &str) -> Result<String> {
    if !safe(s) {
        return Err("invalid_params");
    }
    Ok(format!(
        "\"{}\"",
        s.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}
async fn write(w: &mut Wire, bytes: &[u8]) -> Result<()> {
    w.write_all(bytes)
        .await
        .map_err(|_| "mail_network_failed")?;
    w.flush().await.map_err(|_| "mail_network_failed")
}
async fn line(w: &mut Wire) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let buf = w.fill_buf().await.map_err(|_| "mail_network_failed")?;
        if buf.is_empty() {
            return Err("mail_connection_closed");
        }
        let n = buf
            .iter()
            .position(|b| *b == b'\n')
            .map_or(buf.len(), |n| n + 1);
        if out.len() + n > 65536 {
            return Err("mail_response_too_large");
        }
        out.extend_from_slice(&buf[..n]);
        w.consume(n);
        if out.ends_with(b"\n") {
            return Ok(out);
        }
    }
}
async fn response(w: &mut Wire, tag: &str, continuation: bool) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    response_each(w, tag, continuation, |record| {
        out.extend_from_slice(record);
        Ok(())
    })
    .await?;
    Ok(out)
}
/// Read one reply under `COMMAND_BUDGET`: a server that takes a command and
/// then goes quiet fails the call here, rather than holding it until the
/// conversation as a whole runs out of time.
async fn response_each(
    w: &mut Wire,
    tag: &str,
    continuation: bool,
    visit: impl FnMut(&[u8]) -> Result<()>,
) -> Result<()> {
    tokio::time::timeout(
        COMMAND_BUDGET,
        records(w, tag, continuation, visit, |_| "imap_command_failed"),
    )
    .await
    .unwrap_or(Err("request_timed_out"))
}
/// Visit complete IMAP response records, keeping literals attached to their
/// protocol record. UID inventories can retain only numbers instead of a full
/// response and a second, much larger parsed syntax tree. A tagged NO or BAD
/// ends the read with the error `refusal` names for that reply.
async fn records(
    w: &mut Wire,
    tag: &str,
    continuation: bool,
    mut visit: impl FnMut(&[u8]) -> Result<()>,
    refusal: fn(&str) -> &'static str,
) -> Result<()> {
    let mut total = 0;
    loop {
        let l = line(w).await?;
        if total + l.len() > LIMIT {
            return Err("mail_response_too_large");
        }
        let text = String::from_utf8_lossy(&l);
        if text.starts_with(&format!("{tag} ")) {
            if !text[tag.len() + 1..]
                .to_ascii_uppercase()
                .starts_with("OK ")
                && text[tag.len() + 1..].trim() != "OK"
            {
                return Err(refusal(&text[tag.len() + 1..]));
            }
            visit(&l)?;
            return Ok(());
        }
        if text.starts_with("* BYE") {
            return Err("mail_connection_closed");
        }
        if text.starts_with('+') {
            if continuation {
                return Ok(());
            }
            return Err("imap_unexpected_continuation");
        }
        let mut literal = if status_line(&text) {
            None
        } else {
            literal_length(&text)
        };
        total += l.len();
        let mut record = l;
        while let Some(n) = literal {
            let n = n.map_err(|_| "imap_invalid_response")?;
            if n > LIMIT - total {
                return Err("mail_response_too_large");
            }
            let start = record.len();
            record.resize(start + n, 0);
            w.read_exact(&mut record[start..])
                .await
                .map_err(|_| "mail_network_failed")?;
            total += n;
            let suffix = line(w).await?;
            if total + suffix.len() > LIMIT {
                return Err("mail_response_too_large");
            }
            total += suffix.len();
            literal = literal_length(&String::from_utf8_lossy(&suffix));
            record.extend(suffix);
        }
        visit(&record)?;
    }
}
/// Untagged status responses end in free-form `resp-text` (RFC 3501 §7.1),
/// which may contain braces that only look like a literal announcement.
fn status_line(line: &str) -> bool {
    let Some(rest) = line.strip_prefix("* ") else {
        return false;
    };
    let word = rest
        .split(' ')
        .next()
        .unwrap_or("")
        .trim_end_matches(['\r', '\n']);
    ["OK", "NO", "BAD", "PREAUTH", "BYE"]
        .iter()
        .any(|status| word.eq_ignore_ascii_case(status))
}
/// Wait for a `+` continuation, skipping untagged updates a pooled connection
/// may still flush first. Anything else is `refusal`.
async fn continuation(w: &mut Wire, refusal: &'static str) -> Result<()> {
    tokio::time::timeout(COMMAND_BUDGET, async {
        let mut total = 0;
        loop {
            let l = line(w).await?;
            total += l.len();
            if total > 65536 {
                return Err("mail_response_too_large");
            }
            if l.starts_with(b"+") {
                return Ok(());
            }
            let text = String::from_utf8_lossy(&l);
            if !text.starts_with("* ") || text.starts_with("* BYE") {
                return Err(refusal);
            }
            if !status_line(&text) && literal_length(&text).is_some() {
                return Err(refusal);
            }
        }
    })
    .await
    .unwrap_or(Err("request_timed_out"))
}
/// The octet count a line announces with a trailing `{n}` or `{n+}` literal.
fn literal_length(line: &str) -> Option<std::result::Result<usize, std::num::ParseIntError>> {
    line.trim_end_matches(['\r', '\n'])
        .rsplit_once('{')
        .and_then(|(_, s)| s.strip_suffix('}'))
        .map(|s| s.trim_end_matches('+').parse::<usize>())
}
async fn command(w: &mut Wire, cmd: &str) -> Result<Vec<u8>> {
    write(w, format!("O1 {cmd}\r\n").as_bytes()).await?;
    response(w, "O1", false).await
}
async fn tls(w: Wire, host: &str) -> Result<Wire> {
    if !w.buffer().is_empty() {
        return Err("mail_tls_failed");
    }
    tls_with_roots(w, host, crate::tls::roots()).await
}
async fn tls_with_roots(w: Wire, host: &str, roots: impl Into<Arc<RootCertStore>>) -> Result<Wire> {
    let config = ClientConfig::builder_with_provider(Arc::new(
        tokio_rustls::rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|_| "mail_tls_failed")?
    .with_root_certificates(roots)
    .with_no_client_auth();
    tls_with_config(w, host, config).await
}
async fn tls_with_config(w: Wire, host: &str, config: ClientConfig) -> Result<Wire> {
    if !w.buffer().is_empty() {
        return Err("mail_tls_failed");
    }
    let name = ServerName::try_from(host.to_owned()).map_err(|_| "invalid_params")?;
    let stream = TlsConnector::from(Arc::new(config))
        .connect(name, w.into_inner())
        .await
        .map_err(|_| "mail_tls_failed")?;
    Ok(BufReader::new(Box::new(stream)))
}
mod bridge_tls;
async fn dial_host(host: &str, port: u16) -> Result<TcpStream> {
    let addresses = async {
        if let Ok(ip) = host.parse::<std::net::IpAddr>() {
            return Ok(vec![ip]);
        }
        crate::platform::dns::lookup_ips(host)
            .await
            .map_err(|_| "mail_dns_failed")
    };
    dial_resolved(addresses, port).await
}
async fn dial_resolved(
    addresses: impl std::future::Future<Output = Result<Vec<std::net::IpAddr>>>,
    port: u16,
) -> Result<TcpStream> {
    for ip in addresses.await? {
        if let Ok(stream) = TcpStream::connect(std::net::SocketAddr::new(ip, port)).await {
            return Ok(stream);
        }
    }
    Err("mail_network_failed")
}
async fn connect(settings: &Value, smtp: bool) -> Result<Wire> {
    connect_with_dial(settings, smtp, |host, port| async move {
        dial_host(&host, port).await
    })
    .await
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Transport {
    Tls,
    StartTls,
    #[cfg(any(test, feature = "integration-test-credentials"))]
    TestPlaintext,
}
async fn connect_with_dial<F, Fut>(settings: &Value, smtp: bool, dial: F) -> Result<Wire>
where
    F: FnOnce(String, u16) -> Fut,
    Fut: std::future::Future<Output = Result<TcpStream>>,
{
    let host = string(settings, if smtp { "smtpHost" } else { "imapHost" })?;
    if host.is_empty()
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-:".contains(&b))
    {
        return Err("invalid_params");
    }
    let port = settings[if smtp { "smtpPort" } else { "imapPort" }]
        .as_u64()
        .filter(|p| *p > 0 && *p <= 65535)
        .ok_or("invalid_params")? as u16;
    let loopback = matches!(host, "127.0.0.1" | "::1" | "localhost");
    let allow_self_signed = loopback && settings["insecure"] == true;
    // Bridge supports custom ports. Its clear greeting still requires STARTTLS;
    // `insecure` relaxes certificate trust, never the encryption requirement.
    // Remote nonstandard ports retain the existing implicit-TLS convention.
    let transport = if (smtp && matches!(port, 25 | 587))
        || (!smtp && port == 143)
        || (loopback && port != if smtp { 465 } else { 993 })
    {
        Transport::StartTls
    } else {
        Transport::Tls
    };
    // Plain peers are only available in test builds, by explicit fixture opt-in.
    #[cfg(any(test, feature = "integration-test-credentials"))]
    let transport = if allow_self_signed && settings["testPlaintext"] == true {
        Transport::TestPlaintext
    } else {
        transport
    };
    let dial_host = if host == "localhost" {
        "127.0.0.1"
    } else {
        host
    };
    let stream = dial(dial_host.to_owned(), port).await?;
    let w: Wire = BufReader::new(Box::new(stream));
    handshake(w, host, smtp, allow_self_signed, transport).await
}
async fn handshake(
    mut w: Wire,
    host: &str,
    smtp: bool,
    allow_self_signed: bool,
    transport: Transport,
) -> Result<Wire> {
    if transport == Transport::Tls {
        w = secure(w, host, allow_self_signed).await?
    }
    if smtp {
        smtp_response(&mut w, 220).await?;
    } else {
        let greeting = line(&mut w).await?;
        if !greeting.starts_with(b"* OK") {
            return Err("imap_invalid_response");
        }
    }
    if transport == Transport::StartTls {
        if smtp {
            smtp_cmd(&mut w, "EHLO omamail", 250).await?;
            smtp_cmd(&mut w, "STARTTLS", 220).await?;
        } else {
            command(&mut w, "STARTTLS").await?;
        }
        w = secure(w, host, allow_self_signed).await?;
    }
    Ok(w)
}
async fn secure(w: Wire, host: &str, allow_self_signed: bool) -> Result<Wire> {
    if allow_self_signed {
        bridge_tls::upgrade(w, host).await
    } else {
        tls(w, host).await
    }
}
fn credentials(p: &Value) -> Result<(String, String)> {
    let supplied = string(p, "credential")?;
    let username = string(&p["settings"], "username")?;
    let secret = if p["oauth"] == true {
        supplied
    } else {
        supplied
            .strip_prefix(&format!("{username}:"))
            .ok_or("invalid_params")?
    };
    if username.is_empty() || secret.is_empty() || !safe(username) || !safe(secret) {
        return Err("invalid_params");
    }
    Ok((username.to_owned(), secret.to_owned()))
}
async fn login(w: &mut Wire, p: &Value) -> Result<()> {
    let (user, secret) = credentials(p)?;
    if p["oauth"] == true {
        write(w, b"O1 AUTHENTICATE XOAUTH2\r\n").await?;
        continuation(w, "mail_auth_failed").await?;
        let auth = STANDARD.encode(format!("user={user}\x01auth=Bearer {secret}\x01\x01"));
        write(w, format!("{auth}\r\n").as_bytes()).await?;
    } else {
        write(
            w,
            format!("O1 LOGIN {} {}\r\n", quote(&user)?, quote(&secret)?).as_bytes(),
        )
        .await?;
    }
    login_response(w).await
}
/// Only a tagged NO/BAD means the credentials were refused. A dropped
/// connection or a BYE during the exchange is a transport failure, which
/// callers retry sooner than they would a bad password.
async fn login_response(w: &mut Wire) -> Result<()> {
    tokio::time::timeout(
        COMMAND_BUDGET,
        records(w, "O1", false, |_| Ok(()), login_refusal),
    )
    .await
    .unwrap_or(Err("request_timed_out"))
}
/// The error a refused sign-in reports, read from the RFC 5530 response code
/// the server put in front of its text: `NO [EXPIRED] ...` asks for a new
/// password where `NO [UNAVAILABLE] ...` asks only for patience. Only the
/// bracketed code is read, and only a known code changes the answer. The
/// server's free text never leaves the backend, so a server cannot write the
/// sentence a user reads.
fn login_refusal(reply: &str) -> &'static str {
    let code = reply
        .split_once(' ')
        .map(|(_, text)| text.trim_start())
        .and_then(|text| text.strip_prefix('['))
        .and_then(|text| text.split_once(']'))
        .map(|(code, _)| code.split_whitespace().next().unwrap_or(""))
        .unwrap_or("");
    match code.to_ascii_uppercase().as_str() {
        "AUTHORIZATIONFAILED" => "mail_auth_unauthorized",
        "EXPIRED" => "mail_auth_expired",
        "PRIVACYREQUIRED" => "mail_auth_privacy_required",
        "CONTACTADMIN" => "mail_auth_contact_admin",
        "UNAVAILABLE" => "mail_auth_unavailable",
        // AUTHENTICATIONFAILED, a code this list does not know, or no code.
        _ => "mail_auth_failed",
    }
}
/// Read live LIST/SPECIAL-USE facts without touching the folder cache or
/// persistent account metadata. Execution retains these exact destinations.
pub(crate) async fn planned_action_availability(
    account: &str,
    refusals: Value,
) -> Result<crate::mail::action::ActionAvailability> {
    tokio::time::timeout(CALL_BUDGET, async {
        let params = resolve_account(
            &json!({"accountId":account,"readOnly":true}),
            "imap.folders",
        )
        .await?;
        let (mut wire, key) = acquire(&params).await?;
        let boxes = read::discover_mailboxes(&mut wire).await?;
        release(wire, key).await;
        Ok(crate::mail::action::ActionAvailability {
            refusals,
            mailboxes: json!({
                // Offered as archiving from INBOX can go; a move out of a Gmail label is refused when planned.
                "archive":read::archive_folder(&boxes, true).is_ok(),
                "trash":boxes.special.contains_key("\\trash"),
                "spam":boxes.special.contains_key("\\junk"),
            }),
            mailbox_required: Value::Null,
            rows_context: serde_json::to_value(boxes).map_err(|_| "imap_invalid_response")?,
        })
    })
    .await
    .unwrap_or(Err("request_timed_out"))
}

pub(crate) async fn execute_planned_action(
    method: &str,
    params: &Value,
    context: &Value,
) -> Result<Value> {
    execute_action(method, params, context, false).await
}

async fn execute_action(
    method: &str,
    params: &Value,
    context: &Value,
    direct: bool,
) -> Result<Value> {
    if !matches!(method, "imap.modify" | "imap.trash" | "imap.untrash") {
        return Err("method_not_found");
    }
    let boxes: Option<read::Mailboxes> = if context.is_null() {
        None
    } else {
        Some(serde_json::from_value(context.clone()).map_err(|_| "invalid_params")?)
    };
    mutation::validate(method, params)?;
    let ids: Vec<_> = params["ids"]
        .as_array()
        .ok_or("invalid_params")?
        .iter()
        .map(|id| {
            let id = id.as_str().ok_or("invalid_params")?;
            let parsed = message_id(id)?;
            Ok((id, (parsed.folder.to_owned(), parsed.validity)))
        })
        .collect::<Result<_>>()?;
    let mut completed = Vec::new();
    let result = tokio::time::timeout(CALL_BUDGET, async {
        let params = resolve_account(params, method).await?;
        credentials(&params)?;
        mutation::call_planned(
            method,
            &params,
            &mut SendPhase::default(),
            boxes.as_ref(),
            Some(&mut completed),
        )
        .await
    })
    .await
    .unwrap_or(Err("request_timed_out"));
    if direct {
        match result {
            Ok(reply) => return Ok(reply),
            Err(error) if completed.is_empty() => return Err(error),
            Err(_) => {}
        }
    }
    let (succeeded, failed): (Vec<_>, Vec<_>) = ids
        .into_iter()
        .partition(|(_, folder)| completed.contains(folder));
    Ok(json!({
        "succeededIds":succeeded.iter().map(|(id,_)|id).collect::<Vec<_>>(),
        "failedIds":failed.iter().map(|(id,_)|id).collect::<Vec<_>>(),
        "error":result.err(),
    }))
}

pub async fn call(method: &str, p: &Value) -> Result<Value> {
    if matches!(method, "imap.modify" | "imap.trash" | "imap.untrash") {
        return execute_action(method, p, &Value::Null, true).await;
    }
    read::validate(method, p)?;
    mutation::validate(method, p)?;
    let mut phase = SendPhase::default();
    if method == "imap.cancel" {
        return cancel::cancel(p).await;
    }
    if matches!(
        method,
        "imap.folders"
            | "imap.list"
            | "imap.listContinue"
            | "imap.messages"
            | "imap.count"
            | "imap.attachment"
            | "imap.check"
    ) {
        return cancel::run(p, call_inner(method, p, &mut phase)).await;
    }
    call_inner(method, p, &mut phase).await
}
pub(crate) async fn send_queued(p: &Value, phase: &mut SendPhase) -> Result<Value> {
    let result = async {
        mutation::validate("imap.send", p)?;
        call_inner("imap.send", p, phase).await
    }
    .await;
    phase.queued_result(result)
}

async fn call_inner(method: &str, p: &Value, phase: &mut SendPhase) -> Result<Value> {
    match tokio::time::timeout(CALL_BUDGET, async {
        let resolved = resolve_account(p, method).await?;
        execute(method, &resolved, phase).await
    })
    .await
    {
        Ok(result) => result,
        Err(_) if *phase == SendPhase::Accepted => Ok(
            json!({"sent":true,"warning":"Sent, but the copy for the Sent folder could not be saved"}),
        ),
        Err(_) if matches!(method, "smtp.send" | "imap.send") => Err("smtp_delivery_unknown"),
        Err(_) => Err("request_timed_out"),
    }
}
async fn resolve_account(p: &Value, method: &str) -> Result<Value> {
    let Some(account) = p.get("accountId").and_then(Value::as_str) else {
        return Ok(p.clone());
    };
    let provider = if account.starts_with("outlook:") {
        "outlook"
    } else if account.starts_with("imap:") {
        "imap"
    } else {
        return Err("invalid_params");
    };
    let owned = account.to_owned();
    let read_only = p["readOnly"] == true;
    let entry = tokio::task::spawn_blocking(move || {
        if read_only {
            crate::auth::settings_readonly(provider, &owned)
        } else {
            crate::auth::settings(provider, &owned)
        }
    })
    .await
    .map_err(|_| "worker_failed")??;
    let mut result = p.clone();
    let credential = if provider == "outlook" {
        let username = account.strip_prefix("outlook:").ok_or("invalid_params")?;
        result["settings"] = outlook_settings(&entry, username);
        result["oauth"] = json!(true);
        let resource = if method == "imap.send" && result["settings"]["send"] == "graph" {
            "graph"
        } else {
            "mail"
        };
        if read_only {
            crate::auth::access_token_readonly("outlook", account, resource).await?
        } else {
            crate::auth::access_token("outlook", account, resource).await?
        }
    } else {
        result["settings"] = entry["imap"].clone();
        result["oauth"] = json!(false);
        let username = string(&result["settings"], "username")?;
        format!(
            "{username}:{}",
            crate::auth::password("imap", account).await?
        )
    };
    result["credential"] = json!(credential);
    Ok(result)
}
fn outlook_settings(entry: &Value, username: &str) -> Value {
    let tenant = entry["imap"]["tenant"]
        .as_str()
        .unwrap_or("consumers")
        .trim()
        .to_ascii_lowercase();
    let work = !tenant.is_empty()
        && tenant != "consumers"
        && tenant.len() <= 255
        && !tenant.contains("..")
        && tenant
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b));
    json!({"imapHost":"outlook.office365.com","imapPort":993,"smtpHost":if work{"smtp.office365.com"}else{"smtp-mail.outlook.com"},"smtpPort":587,"username":username,"insecure":false,"send":entry["imap"]["send"]})
}
fn unsafe_fetch(command: &str) -> bool {
    let upper = command.to_ascii_uppercase();
    if !upper.starts_with("UID FETCH ") {
        return false;
    }
    upper
        .split(|c: char| c.is_whitespace() || c == '(' || c == ')')
        .any(|part| matches!(part, "RFC822" | "RFC822.TEXT" | "BODY"))
}
async fn execute(method: &str, p: &Value, phase: &mut SendPhase) -> Result<Value> {
    credentials(p)?;
    if matches!(
        method,
        "imap.folders"
            | "imap.list"
            | "imap.listContinue"
            | "imap.messages"
            | "imap.count"
            | "imap.attachment"
    ) {
        return read::call(method, p).await;
    }
    if matches!(
        method,
        "imap.createFolder"
            | "imap.renameFolder"
            | "imap.deleteFolder"
            | "imap.saveDraft"
            | "imap.deleteDraft"
            | "imap.send"
    ) {
        return mutation::call(method, p, phase).await;
    }
    // Validate the entire batch and envelope before opening any socket.
    credentials(p)?;
    let folder = p["folder"].as_str().unwrap_or("");
    let quoted = quote(folder)?;
    let commands = if method == "imap.request" {
        p["commands"]
            .as_array()
            .ok_or("invalid_params")?
            .iter()
            .map(|v| {
                let s = v.as_str().ok_or("invalid_params")?;
                if !safe(s)
                    || s.len() > 65536
                    || s.eq_ignore_ascii_case("EXPUNGE")
                    || s.to_ascii_uppercase().contains("BODY[")
                    || unsafe_fetch(s)
                {
                    return Err("invalid_params");
                }
                let upper = s.to_ascii_uppercase();
                if ![
                    "CAPABILITY",
                    "LIST ",
                    "UID SEARCH ",
                    "UID FETCH ",
                    "UID STORE ",
                    "UID COPY ",
                    "UID MOVE ",
                    "UID EXPUNGE ",
                    "STATUS ",
                    "CREATE ",
                    "RENAME ",
                    "DELETE ",
                    "NOOP",
                ]
                .iter()
                .any(|prefix| upper.starts_with(prefix))
                {
                    return Err("invalid_params");
                }
                Ok(s)
            })
            .collect::<Result<Vec<_>>>()?
    } else {
        Vec::new()
    };
    if commands.len() > 512 {
        return Err("invalid_params");
    }
    if method == "smtp.send" {
        return send(p, phase).await;
    }
    if !matches!(method, "imap.request" | "imap.append" | "imap.check") {
        return Err("method_not_found");
    }
    let append = if method == "imap.append" {
        let body = STANDARD
            .decode(string(p, "body")?)
            .map_err(|_| "invalid_params")?;
        if body.len() > LIMIT {
            return Err("invalid_params");
        }
        let flag = match string(p, "flags")? {
            "seen" => "\\Seen",
            "draft" => "\\Draft",
            _ => return Err("invalid_params"),
        };
        Some((body, flag))
    } else {
        None
    };
    let changes_folders = commands.iter().any(|cmd| {
        ["CREATE ", "RENAME ", "DELETE "]
            .iter()
            .any(|prefix| cmd.to_ascii_uppercase().starts_with(prefix))
    });
    let expected = if commands.iter().any(|cmd| {
        cmd.as_bytes()
            .get(..4)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"UID "))
    }) {
        // Folder changes can remove or rename the mailbox selected for a UID batch.
        if folder.is_empty() || changes_folders {
            return Err("invalid_params");
        }
        Some(
            p["uidValidity"]
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .filter(|n| *n > 0)
                .ok_or("invalid_params")?,
        )
    } else {
        None
    };
    let (mut w, key) = acquire(p).await?;
    if method == "imap.check" {
        let data = command(&mut w, "STATUS INBOX (UNSEEN MESSAGES UIDNEXT UIDVALIDITY)").await?;
        release(w, key).await;
        let (unseen, fingerprint) = inbox_status(&data)?;
        return Ok(json!({"estimate":unseen,"messages":[],"fingerprint":fingerprint}));
    }
    let mut out = Vec::new();
    if let Some((body, flag)) = append {
        write(
            &mut w,
            format!("O1 APPEND {quoted} ({flag}) {{{}}}\r\n", body.len()).as_bytes(),
        )
        .await?;
        // APPEND must be granted a continuation before any message bytes are sent.
        continuation(&mut w, "imap_command_failed").await?;
        write(&mut w, &body).await?;
        write(&mut w, b"\r\n").await?;
        response(&mut w, "O1", false).await?;
    } else {
        if let Some(expected) = expected {
            select_current(&mut w, folder, expected).await?;
        } else if !folder.is_empty() {
            command(&mut w, &format!("SELECT {quoted}")).await?;
        }
        for cmd in commands {
            let part = command(&mut w, cmd).await?;
            if out.len() + part.len() > LIMIT {
                return Err("mail_response_too_large");
            }
            out.extend(part);
        }
        if changes_folders {
            read::invalidate().await;
        }
    }
    release(w, key).await;
    Ok(json!({"data":STANDARD.encode(out)}))
}
/// The `UNSEEN` count of the `* STATUS` reply and a fingerprint of that reply
/// alone, so server timings in the tagged completion never change it.
fn inbox_status(data: &[u8]) -> Result<(u64, String)> {
    let text = String::from_utf8_lossy(data);
    let status = text
        .split_inclusive('\n')
        .find(|l| {
            l.get(..9)
                .is_some_and(|head| head.eq_ignore_ascii_case("* STATUS "))
        })
        .ok_or("imap_invalid_response")?;
    let tokens: Vec<_> = status
        .split(|c: char| c.is_whitespace() || c == '(' || c == ')')
        .filter(|t| !t.is_empty())
        .collect();
    let unseen = tokens
        .windows(2)
        .find(|w| w[0].eq_ignore_ascii_case("UNSEEN"))
        .and_then(|w| w[1].parse::<u64>().ok())
        .ok_or("imap_invalid_response")?;
    Ok((unseen, STANDARD.encode(status.trim_end())))
}
async fn smtp_reply_code(w: &mut Wire) -> Result<u16> {
    let mut total = 0;
    let mut first = None;
    loop {
        let line = line(w).await?;
        total += line.len();
        let reply = line.strip_suffix(b"\r\n").ok_or("smtp_invalid_response")?;
        if total > 65536
            || reply.len() < 3
            || !reply[..3].iter().all(u8::is_ascii_digit)
            || reply[3..]
                .iter()
                .any(|b| b.is_ascii_control() && *b != b'\t')
        {
            return Err("smtp_invalid_response");
        }
        let code = u16::from(reply[0] - b'0') * 100
            + u16::from(reply[1] - b'0') * 10
            + u16::from(reply[2] - b'0');
        if first.get_or_insert(code) != &code {
            return Err("smtp_invalid_response");
        }
        match reply.get(3) {
            None | Some(b' ') => return Ok(code),
            Some(b'-') => {}
            _ => return Err("smtp_invalid_response"),
        }
    }
}

async fn smtp_response(w: &mut Wire, wanted: u16) -> Result<()> {
    if smtp_reply_code(w).await? == wanted {
        Ok(())
    } else {
        Err("smtp_command_failed")
    }
}
async fn smtp_cmd(w: &mut Wire, cmd: &str, code: u16) -> Result<()> {
    write(w, format!("{cmd}\r\n").as_bytes()).await?;
    smtp_response(w, code).await
}
fn smtp_data(body: &[u8]) -> Result<Vec<u8>> {
    if body
        .iter()
        .enumerate()
        .any(|(i, b)| *b == b'\r' && body.get(i + 1) != Some(&b'\n'))
    {
        return Err("invalid_params");
    }
    let mut encoded = Vec::with_capacity(body.len() + 128);
    for l in body
        .strip_suffix(b"\n")
        .unwrap_or(body)
        .split(|b| *b == b'\n')
    {
        let l = l.strip_suffix(b"\r").unwrap_or(l);
        if l.starts_with(b".") {
            encoded.push(b'.')
        }
        encoded.extend_from_slice(l);
        encoded.extend_from_slice(b"\r\n");
    }
    encoded.extend_from_slice(b".\r\n");
    Ok(encoded)
}
async fn send(p: &Value, phase: &mut SendPhase) -> Result<Value> {
    let body = STANDARD
        .decode(string(p, "body")?)
        .map_err(|_| "invalid_params")?;
    if body.len() > LIMIT {
        return Err("invalid_params");
    }
    fn address(s: &str) -> Result<&str> {
        if s.is_empty() || !safe(s) || s.bytes().any(|b| b"<> ".contains(&b)) {
            Err("invalid_params")
        } else {
            Ok(s)
        }
    }
    let from = address(string(p, "from")?)?;
    let to = p["recipients"]
        .as_array()
        .ok_or("invalid_params")?
        .iter()
        .map(|v| address(v.as_str().ok_or("invalid_params")?))
        .collect::<Result<Vec<_>>>()?;
    if to.is_empty() || to.len() > 1000 {
        return Err("invalid_params");
    }
    let encoded = smtp_data(&body)?;
    let (user, secret) = credentials(p)?;
    let mut w = connect(&p["settings"], true).await?;
    smtp_cmd(&mut w, "EHLO omamail", 250).await?;
    let auth = if p["oauth"] == true {
        format!(
            "AUTH XOAUTH2 {}",
            STANDARD.encode(format!("user={user}\x01auth=Bearer {secret}\x01\x01"))
        )
    } else {
        format!(
            "AUTH PLAIN {}",
            STANDARD.encode(format!("\0{user}\0{secret}"))
        )
    };
    smtp_cmd(&mut w, &auth, 235)
        .await
        .map_err(|_| "mail_auth_failed")?;
    smtp_cmd(&mut w, &format!("MAIL FROM:<{from}>"), 250).await?;
    for recipient in to {
        smtp_cmd(&mut w, &format!("RCPT TO:<{recipient}>"), 250).await?;
    }
    smtp_cmd(&mut w, "DATA", 354).await?;
    // After DATA starts, a failed final reply cannot prove the message was not delivered.
    *phase = SendPhase::AwaitingReply;
    write(&mut w, &encoded)
        .await
        .map_err(|_| "smtp_delivery_unknown")?;
    match smtp_reply_code(&mut w).await {
        Ok(250) => Ok(json!({"sent":true})),
        Ok(400..=599) => {
            // A complete negative completion reply after the final dot refuses
            // this message. Preserve the existing direct SMTP RPC error code.
            *phase = SendPhase::NotSent;
            Err("smtp_delivery_unknown")
        }
        _ => Err("smtp_delivery_unknown"),
    }
}
#[cfg(test)]
mod tests;
