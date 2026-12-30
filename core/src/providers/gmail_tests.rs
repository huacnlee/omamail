use super::*;

#[tokio::test]
async fn resource_methods_validate_before_credentials() {
    let session = &Session::default();
    for method in [
        "gmail.labels",
        "gmail.labelCounts",
        "gmail.profile",
        "gmail.sendAs",
    ] {
        assert_eq!(
            session
                .call(
                    method,
                    &json!({"accountId":"a@example.org", "unexpected":true})
                )
                .await,
            Err("invalid_params")
        );
    }
    assert_eq!(
        session
            .call("gmail.labelCounts", &json!({"accountId":"a@example.org"}))
            .await,
        Err("invalid_params")
    );
}
use std::cell::Cell;

fn grant(value: &str) -> Result<Value, &'static str> {
    Ok(json!({"access_token":value,"expires_in":3600}))
}

#[tokio::test]
async fn unauthorized_reauthenticates_once_and_caches_replacement() {
    let session = &Session::default();
    let refreshes = &Cell::new(0);
    let gets = &Cell::new(0);
    let result = session
        .get_with(
            "one",
            || async {
                refreshes.set(refreshes.get() + 1);
                grant(if refreshes.get() == 1 { "old" } else { "new" })
            },
            |token| async move {
                gets.set(gets.get() + 1);
                if token == "old" {
                    Err("gmail_unauthorized")
                } else {
                    Ok(json!({"id":"mail"}))
                }
            },
        )
        .await;
    assert_eq!(result, Ok(json!({"id":"mail"})));
    assert_eq!(refreshes.get(), 2);
    assert_eq!(gets.get(), 2);
    assert_eq!(
        session
            .get_with(
                "one",
                || async { panic!("cached token lost") },
                |token| async move { Ok(json!(token)) }
            )
            .await,
        Ok(json!("new"))
    );
}

#[tokio::test]
async fn repeated_unauthorized_stops_after_one_retry() {
    let session = &Session::default();
    let refreshes = &Cell::new(0);
    let gets = &Cell::new(0);
    assert_eq!(
        session
            .get_with(
                "one",
                || async {
                    refreshes.set(refreshes.get() + 1);
                    grant("token")
                },
                |_| async {
                    gets.set(gets.get() + 1);
                    Err("gmail_unauthorized")
                }
            )
            .await,
        Err("gmail_unauthorized")
    );
    assert_eq!(refreshes.get(), 2);
    assert_eq!(gets.get(), 2);
}

#[tokio::test]
async fn non_authentication_errors_do_not_retry() {
    let session = &Session::default();
    let refreshes = &Cell::new(0);
    let gets = &Cell::new(0);
    assert_eq!(
        session
            .get_with(
                "one",
                || async {
                    refreshes.set(refreshes.get() + 1);
                    grant("token")
                },
                |_| async {
                    gets.set(gets.get() + 1);
                    Err("gmail_http_failed")
                }
            )
            .await,
        Err("gmail_http_failed")
    );
    assert_eq!(refreshes.get(), 1);
    assert_eq!(gets.get(), 1);
}

#[tokio::test]
async fn invalidation_stops_old_request_retry_but_allows_new_requests() {
    let session = &Session::default();
    let refreshes = &Cell::new(0);
    assert_eq!(
        session
            .get_with(
                "one",
                || async {
                    refreshes.set(refreshes.get() + 1);
                    grant("old")
                },
                |_| async {
                    session
                        .call("gmail.invalidate", &json!({"accountId":"one"}))
                        .await
                        .unwrap();
                    Err("gmail_unauthorized")
                }
            )
            .await,
        Err("gmail_session_invalidated")
    );
    assert_eq!(refreshes.get(), 1);
    assert_eq!(
        session
            .get_with(
                "one",
                || async { grant("new") },
                |token| async move { Ok(json!(token)) }
            )
            .await,
        Ok(json!("new"))
    );
}

#[tokio::test]
async fn old_unauthorized_cannot_evict_concurrently_refreshed_token() {
    let session = &Session::default();
    let first = &Cell::new(true);
    let result = session
        .get_with(
            "one",
            || async { grant("old") },
            |token| async move {
                if first.replace(false) {
                    assert_eq!(
                        session
                            .get_with(
                                "one",
                                || async { grant("new") },
                                |inner| async move {
                                    if inner == "old" {
                                        Err("gmail_unauthorized")
                                    } else {
                                        Ok(json!(inner))
                                    }
                                }
                            )
                            .await,
                        Ok(json!("new"))
                    );
                    Err("gmail_unauthorized")
                } else {
                    Ok(json!(token))
                }
            },
        )
        .await;
    assert_eq!(result, Ok(json!("new")));
}

#[tokio::test]
async fn invalidation_during_refresh_cannot_publish_token_or_send_get() {
    let session = &Session::default();
    let started = tokio::sync::Notify::new();
    let done = tokio::sync::Notify::new();
    let request = session.get_with(
        "one",
        || async {
            started.notify_one();
            tokio::time::timeout(Duration::from_secs(2), done.notified())
                .await
                .expect("invalidate must not wait for remote refresh");
            grant("old")
        },
        |_| async { panic!("invalidated refresh must not send HTTP GET") },
    );
    let invalidate = async {
        started.notified().await;
        session
            .call("gmail.invalidate", &json!({"accountId":"one"}))
            .await
            .unwrap();
        done.notify_one();
    };
    let (result, ()) = tokio::join!(request, invalidate);
    assert_eq!(result, Err("gmail_session_invalidated"));
    assert_eq!(
        session
            .get_with(
                "one",
                || async { grant("new") },
                |token| async move { Ok(json!(token)) }
            )
            .await,
        Ok(json!("new"))
    );
}

#[tokio::test]
async fn slow_account_refresh_does_not_stall_another_account() {
    // A single-thread runtime proves the wait yields, rather than being hidden by workers.
    let session = &Session::default();
    let started = tokio::sync::Notify::new();
    let release = tokio::sync::Notify::new();
    let slow = session.get_with(
        "slow",
        || async {
            started.notify_one();
            release.notified().await;
            grant("slow-token")
        },
        |token| async move { Ok(json!(token)) },
    );
    let fast = async {
        started.notified().await;
        let result = tokio::time::timeout(
            Duration::from_secs(2),
            session.get_with(
                "fast",
                || async { grant("fast-token") },
                |token| async move { Ok(json!(token)) },
            ),
        )
        .await
        .expect("fast account must finish before slow refresh is released");
        release.notify_one();
        result
    };
    let (slow, fast) = tokio::join!(slow, fast);
    assert_eq!(slow, Ok(json!("slow-token")));
    assert_eq!(fast, Ok(json!("fast-token")));
}

#[tokio::test]
async fn concurrent_requests_coalesce_refresh_for_one_account() {
    let session = &Session::default();
    let refreshes = &Cell::new(0);
    let refresh = || async {
        refreshes.set(refreshes.get() + 1);
        tokio::task::yield_now().await;
        grant("shared")
    };
    let (first, second) = tokio::join!(
        session.get_with("one", refresh, |token| async move { Ok(json!(token)) }),
        session.get_with("one", refresh, |token| async move { Ok(json!(token)) })
    );
    assert_eq!(first, Ok(json!("shared")));
    assert_eq!(second, first);
    assert_eq!(refreshes.get(), 1);
}

// A grant from `grant` lives 3600 s, cached for 3540 s after the margin.
async fn token_at(
    session: &AccountSession,
    refreshes: &Cell<u32>,
    clock: (Instant, SystemTime),
) -> String {
    let token = session
        .token_with_clock(
            || async {
                refreshes.set(refreshes.get() + 1);
                grant(&format!("grant-{}", refreshes.get()))
            },
            || clock,
        )
        .await
        .unwrap();
    token.value.clone()
}

#[tokio::test]
async fn cached_token_expires_on_wall_time_slept_through_suspend() {
    let session = &AccountSession::new();
    let refreshes = &Cell::new(0);
    let (monotonic, wall) = (Instant::now(), SystemTime::now());
    assert_eq!(
        token_at(session, refreshes, (monotonic, wall)).await,
        "grant-1"
    );
    // Ten awake seconds, two hours of suspend: the monotonic clock alone
    // still calls the grant fresh, but Google expired it an hour ago.
    let resumed = (
        monotonic + Duration::from_secs(10),
        wall + Duration::from_secs(2 * 3600),
    );
    assert_eq!(token_at(session, refreshes, resumed).await, "grant-2");
    assert_eq!(refreshes.get(), 2);
}

#[tokio::test]
async fn cached_token_stays_bounded_by_monotonic_time_when_wall_clock_moves_back() {
    let session = &AccountSession::new();
    let refreshes = &Cell::new(0);
    let (monotonic, wall) = (Instant::now(), SystemTime::now());
    assert_eq!(
        token_at(session, refreshes, (monotonic, wall)).await,
        "grant-1"
    );
    let corrected = (
        monotonic + Duration::from_secs(3540),
        wall - Duration::from_secs(3600),
    );
    assert_eq!(token_at(session, refreshes, corrected).await, "grant-2");
}

#[tokio::test]
async fn cached_token_is_reused_while_both_clocks_are_inside_its_lifetime() {
    let session = &AccountSession::new();
    let refreshes = &Cell::new(0);
    let (monotonic, wall) = (Instant::now(), SystemTime::now());
    assert_eq!(
        token_at(session, refreshes, (monotonic, wall)).await,
        "grant-1"
    );
    let later = Duration::from_secs(3539);
    assert_eq!(
        token_at(session, refreshes, (monotonic + later, wall + later)).await,
        "grant-1"
    );
    assert_eq!(refreshes.get(), 1);
}

#[tokio::test]
async fn cached_token_survives_a_short_suspend_until_its_wall_deadline() {
    let session = &AccountSession::new();
    let refreshes = &Cell::new(0);
    let (monotonic, wall) = (Instant::now(), SystemTime::now());
    assert_eq!(
        token_at(session, refreshes, (monotonic, wall)).await,
        "grant-1"
    );
    let awake = Duration::from_secs(10);
    // A ten-minute nap leaves most of the lifetime, so no needless refresh.
    let napped = (monotonic + awake, wall + Duration::from_secs(600));
    assert_eq!(token_at(session, refreshes, napped).await, "grant-1");
    let last_second = (monotonic + awake, wall + Duration::from_secs(3539));
    assert_eq!(token_at(session, refreshes, last_second).await, "grant-1");
    let deadline = (monotonic + awake, wall + Duration::from_secs(3540));
    assert_eq!(token_at(session, refreshes, deadline).await, "grant-2");
}

#[tokio::test]
async fn invalidate_is_idempotent_without_config_or_keyring() {
    let session = &Session::default();
    for _ in 0..2 {
        assert_eq!(
            session
                .call(
                    "gmail.invalidate",
                    &json!({"accountId":"synthetic@example.org"})
                )
                .await,
            Ok(json!({"invalidated":true}))
        );
    }
    assert_eq!(
        session
            .call(
                "gmail.invalidate",
                &json!({"accountId":"synthetic@example.org", "extra":true})
            )
            .await,
        Err("invalid_params")
    );
}

#[tokio::test]
async fn queued_send_distinguishes_google_refusals_from_unconfirmed_responses() {
    use crate::{
        mail::tests::{account_fixture, isolated},
        test_support::http,
    };
    if isolated() {
        return;
    }
    let account = "sender@example.org";
    let _fixture = account_fixture(json!({"version":1,"activeId":account,
        "accounts":[{"provider":"gmail","email":account}]}));
    let session = Session::default();
    session
        .account(account)
        .unwrap()
        .token_with(|| async { grant("synthetic-token") })
        .await
        .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let transport = reqwest::Client::builder().no_proxy().build().unwrap();
    let params = json!({"accountId":account,"raw":"SGVsbG8"});
    // Reserve a loopback port without listening, so a failed connect cannot
    // have reached a mail endpoint. Rejecting the scheme also precedes I/O.
    let closed = tokio::net::TcpSocket::new_v4().unwrap();
    closed.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    for client in [
        transport.clone(),
        reqwest::Client::builder().https_only(true).build().unwrap(),
    ] {
        let mut phase = crate::providers::SendPhase::default();
        let result = gmail_http::with_test_transport(
            client,
            format!("http://{}", closed.local_addr().unwrap()),
            session.send_queued(&params, &mut phase),
        )
        .await;
        assert_eq!(result, Err("outbox_send_refused"));
    }
    gmail_http::with_test_transport(transport, origin, async {
        for (status, body, expected) in [
            (400, "{}", "outbox_send_refused"),
            (403, "{}", "outbox_send_refused"),
            (404, "{}", "outbox_send_refused"),
            (500, "{}", "outbox_delivery_unknown"),
            (200, "incomplete", "outbox_delivery_unknown"),
            (401, "{}", "outbox_send_refused"),
        ] {
            let read_sent = || async {
                let (mut socket, _) = listener.accept().await.unwrap();
                let request = http::read_request(&mut socket).await.unwrap().unwrap();
                assert_eq!(request.method, "GET");
                http::respond(&mut socket, 200, Some("application/json"), b"{}")
                    .await
                    .unwrap();
            };
            let peer = async {
                read_sent().await;
                let (mut socket, _) = listener.accept().await.unwrap();
                let request = http::read_request(&mut socket).await.unwrap().unwrap();
                assert_eq!(request.path, "/gmail/v1/users/me/messages/send");
                assert_eq!(request.json().unwrap()["raw"], params["raw"]);
                http::respond(
                    &mut socket,
                    status,
                    Some("application/json"),
                    body.as_bytes(),
                )
                .await
                .unwrap();
                if expected == "outbox_delivery_unknown" {
                    // Sent has no such message, so the outcome stays unknown.
                    read_sent().await;
                    read_sent().await;
                }
            };
            let mut phase = crate::providers::SendPhase::default();
            let (result, ()) = tokio::time::timeout(Duration::from_secs(5), async {
                tokio::join!(session.send_queued(&params, &mut phase), peer)
            })
            .await
            .expect("send and test peer finish");
            assert_eq!(result, Err(expected), "HTTP {status}");
        }
    })
    .await;
}

/// Gmail may accept a message and lose the connection before answering. Only
/// its own copy in Sent settles the send; a wrong match would delete the draft
/// of a message nobody received.
#[tokio::test]
async fn lost_send_answer_is_settled_only_by_the_matching_message_in_sent() {
    use crate::{
        mail::tests::{account_fixture, isolated},
        test_support::http,
    };
    use base64::{
        Engine,
        engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    };
    if isolated() {
        return;
    }
    let account = "sender@example.org";
    let _fixture = account_fixture(json!({"version":1,"activeId":account,
        "accounts":[{"provider":"gmail","email":account}]}));
    let fields = json!({
        "from":account, "to":"Reader <reader@example.org>", "cc":"copy@example.org",
        "bcc":"batch-one@example.org", "replyTo":"desk@example.org",
        "subject":"Re: Plan für Mai", "body":"See you at noon.",
        "date":"Tue, 29 Dec 2026 13:03:16 -0700",
        "attachments":[{"filename":"plan.txt","data":STANDARD.encode("first plan")}],
    });
    let build = |fields: &Value| {
        crate::message::compose::build(fields).unwrap()["raw"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    // Gmail's copy carries its own Date and Message-ID.
    let copy = |changes: Value| {
        let mut fields = fields.clone();
        for (key, value) in changes.as_object().unwrap() {
            fields[key] = value.clone();
        }
        let mail = String::from_utf8(URL_SAFE_NO_PAD.decode(build(&fields)).unwrap()).unwrap();
        let lines: Vec<_> = mail
            .split("\r\n")
            .map(|line| {
                if line.starts_with("Date: ") {
                    "Date: Tue, 29 Dec 2026 15:03:26 -0500"
                } else if line.starts_with("Message-ID: ") {
                    "Message-Id: <CAgoogle@mail.gmail.com>"
                } else {
                    line
                }
            })
            .collect();
        URL_SAFE_NO_PAD.encode(lines.join("\r\n"))
    };
    #[derive(Clone, Copy, PartialEq)]
    enum Peer {
        Lists,
        ListsLate,
        FailsOnce,
        FailsBefore,
        SentEarlier,
        SignsOut,
    }
    use Peer::*;
    let file = |name: &str, data: &str| json!({"attachments":[{"filename":name,"data":STANDARD.encode(data)}]});
    for (case, peer, thread, changes, settled) in [
        ("accepted", Lists, "t1", json!({}), true),
        ("listed late", ListsLate, "t1", json!({}), true),
        ("one failed read", FailsOnce, "t1", json!({}), true),
        (
            "Sent unreadable before",
            FailsBefore,
            "t1",
            json!({}),
            false,
        ),
        (
            "identical earlier send",
            SentEarlier,
            "t1",
            json!({}),
            false,
        ),
        ("signed out", SignsOut, "t1", json!({}), false),
        ("thread", Lists, "t2", json!({}), false),
        (
            "from",
            Lists,
            "t1",
            json!({"from":"alias@example.org"}),
            false,
        ),
        ("reply-to", Lists, "t1", json!({"replyTo":""}), false),
        ("to", Lists, "t1", json!({"to":"else@example.org"}), false),
        ("cc", Lists, "t1", json!({"cc":""}), false),
        (
            "bcc",
            Lists,
            "t1",
            json!({"bcc":"batch-two@example.org"}),
            false,
        ),
        ("subject", Lists, "t1", json!({"subject":"Re: Plan"}), false),
        (
            "body",
            Lists,
            "t1",
            json!({"body":"See you at one."}),
            false,
        ),
        ("file", Lists, "t1", file("plan.txt", "second plan"), false),
        (
            "file name",
            Lists,
            "t1",
            file("other.txt", "first plan"),
            false,
        ),
    ] {
        let session = Session::default();
        let grants = session.account(account).unwrap();
        grants
            .token_with(|| async { grant("synthetic-token") })
            .await
            .unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let transport = reqwest::Client::builder().no_proxy().build().unwrap();
        let raw = copy(changes);
        let sends = Cell::new(0);
        let deleted = Cell::new(0);
        let lists = Cell::new(0);
        let after_sign_out = Cell::new(0);
        let server = async {
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let request = http::read_request(&mut socket).await.unwrap().unwrap();
                if grants.check().is_err() {
                    after_sign_out.set(after_sign_out.get() + 1);
                }
                let path = request.path.strip_prefix("/gmail/v1/users/me/").unwrap();
                let mut status = 200;
                let answer = match request.method.as_str() {
                    "POST" => {
                        assert_eq!(path, "messages/send");
                        sends.set(sends.get() + 1);
                        if peer == SignsOut {
                            session
                                .call("gmail.invalidate", &json!({"accountId":account}))
                                .await
                                .unwrap();
                        }
                        continue;
                    }
                    "DELETE" => {
                        assert_eq!(path, "drafts/draft");
                        deleted.set(deleted.get() + 1);
                        json!({})
                    }
                    _ if path.starts_with("drafts?") => {
                        json!({"drafts":[{"id":"draft","message":{"id":"draft-message"}}]})
                    }
                    _ if path.starts_with("messages/ours?") => {
                        json!({"id":"ours","threadId":thread,"raw":raw})
                    }
                    _ => {
                        assert!(path.contains("labelIds=SENT"), "{case}: {path}");
                        let looks = lists.get();
                        lists.set(looks + 1);
                        if (peer == FailsBefore && looks == 0) || (peer == FailsOnce && looks == 1)
                        {
                            status = 500;
                        }
                        let listed = match peer {
                            SentEarlier => true,
                            ListsLate => looks > 1,
                            _ => sends.get() > 0,
                        };
                        let mut rows = vec![json!({"id":"old","threadId":"t1"})];
                        if listed {
                            rows.insert(0, json!({"id":"ours","threadId":thread}));
                        }
                        json!({"messages":rows})
                    }
                };
                http::respond(
                    &mut socket,
                    status,
                    Some("application/json"),
                    answer.to_string().as_bytes(),
                )
                .await
                .unwrap();
            }
        };
        let job = json!({"accountId":account,"provider":"gmail",
            "payload":{"raw":build(&fields),"threadId":"t1","draftId":"draft-message"}});
        let jmap = crate::providers::jmap::Session::default();
        let mut phase = crate::providers::SendPhase::default();
        let result = gmail_http::with_test_transport(transport, origin, async {
            tokio::select! {
                result = crate::outbox::delivery::send_with_phase(&job, &session, &jmap, &mut phase) => result,
                () = server => unreachable!(),
                () = tokio::time::sleep(Duration::from_secs(5)) => panic!("{case}: no outcome"),
            }
        })
        .await;
        let expected = if settled {
            Ok(json!({"id":"ours","threadId":"t1","draftRemoved":true}))
        } else {
            Err("outbox_delivery_unknown")
        };
        assert_eq!(result, expected, "{case}");
        assert_eq!(sends.get(), 1, "{case}: the message must go out once");
        assert_eq!(deleted.get(), usize::from(settled), "{case}: draft");
        assert_eq!(after_sign_out.get(), 0, "{case}: read after signing out");
    }
}

#[tokio::test]
async fn credentials_failure_prevents_refresh_and_mail_network_requests() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let transport = reqwest::Client::builder().no_proxy().build().unwrap();
    let session = Session::default();
    let client = gmail_credentials::Client {
        client_id: "123-synthetic.apps.googleusercontent.com".into(),
        client_secret: "synthetic-client-secret".into(),
    };
    gmail_http::with_test_transport(transport, origin, async {
        for (failure, expected) in [
            (crate::credentials::Error::Missing, "gmail_token_missing"),
            (
                crate::credentials::Error::Unavailable,
                "gmail_keyring_failed",
            ),
        ] {
            let result = session
                .get_with(
                    "synthetic@example.org",
                    || async {
                        let refresh = gmail_credentials::lookup_with(
                            &client,
                            "synthetic@example.org",
                            |_| Err(failure),
                        )?;
                        gmail_http::refresh(&client.client_id, &client.client_secret, &refresh)
                            .await
                    },
                    |token| async move { gmail_http::get(&["profile"], &[], &token).await },
                )
                .await;
            assert_eq!(result, Err(expected));
            assert!(
                tokio::time::timeout(Duration::from_millis(30), listener.accept())
                    .await
                    .is_err(),
                "failed credential lookup opened a network connection"
            );
        }
    })
    .await;
}

// Gmail meters each user at 250 quota units per second and answers a burst
// past that with 403 rateLimitExceeded. Trashing a screen of conversations
// fires one 5-unit call per message, so the session paces every account
// below that line instead of letting the burst reach Google.
#[tokio::test(start_paused = true)]
async fn quota_pacing_lets_a_page_through_and_spreads_a_bulk_trash() {
    let session = Session::default();
    let account = session.account("one").unwrap();
    let started = tokio::time::Instant::now();
    // A page load: one list plus 25 metadata reads, well inside one second.
    for _ in 0..26 {
        account.pace(5).await.unwrap();
    }
    assert_eq!(started.elapsed(), Duration::ZERO);
    // 100 concurrent trash calls are 500 units: at most a burst now, the rest
    // released at the sustained rate rather than all at once.
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..100 {
        let account = Arc::clone(&account);
        tasks.spawn(async move {
            account.pace(5).await.unwrap();
            tokio::time::Instant::now()
        });
    }
    let mut finished = Vec::new();
    while let Some(at) = tasks.join_next().await {
        finished.push(at.unwrap());
    }
    finished.sort();
    let immediate = finished.iter().filter(|at| **at == started).count();
    assert!(
        immediate <= 40,
        "{immediate} calls burst past the quota line"
    );
    let last = finished.last().unwrap().duration_since(started);
    assert!(
        last >= Duration::from_millis(1500),
        "bulk trash finished in {last:?}"
    );
    assert!(
        last <= Duration::from_millis(3500),
        "bulk trash took {last:?}"
    );

    // A cost above the burst size still runs, after the bucket has filled.
    account.pace(u32::MAX).await.unwrap();
    let after = tokio::time::Instant::now();
    account.pace(5).await.unwrap();
    assert!(tokio::time::Instant::now() > after);

    // Accounts do not share a bucket.
    let other = session.account("two").unwrap();
    let before = tokio::time::Instant::now();
    other.pace(5).await.unwrap();
    assert_eq!(tokio::time::Instant::now(), before);

    // A queue deeper than the IPC deadline fails its tail now, not after a
    // timeout that would read as a mutation of unknown outcome.
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..1000 {
        let other = Arc::clone(&other);
        tasks.spawn(async move { other.pace(5).await });
    }
    let mut refused = 0;
    while let Some(result) = tasks.join_next().await {
        refused += usize::from(result.unwrap() == Err("gmail_rate_limited"));
    }
    assert!(
        refused > 0,
        "5000 units at 200/s all waited past the deadline"
    );
    assert!(
        tokio::time::Instant::now().duration_since(before)
            <= QUOTA_MAX_WAIT + Duration::from_secs(1),
        "refused calls waited anyway"
    );
}
