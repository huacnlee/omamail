//! `reader.open` against a JMAP peer that names a message's pictures and
//! serves their bytes apart from it, as every JMAP server does.
use super::super::mail::action_tests::{ACCOUNT, Peer};
use super::*;
use crate::mail::tests::{account_fixture, isolated};
use crate::test_support::jmap::PICTURE;
use base64::Engine;

async fn open(session: &Session, id: &str, step: Value) -> Value {
    static REQUEST: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let request = REQUEST.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut params = json!({"accountId":ACCOUNT,"id":id,"requestId":format!("r{request}"),
        "now":0,"cacheOnly":false,"options":{}});
    params
        .as_object_mut()
        .unwrap()
        .extend(step.as_object().unwrap().clone());
    session.dispatch("reader.open", &params).await.unwrap()
}

/// How many times each view draws the peer's picture. No view may be handed a
/// `cid:` source.
fn drawn(opened: &Value) -> [usize; 2] {
    let picture = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(PICTURE)
    );
    let rendered = &opened["nativeRender"];
    [&rendered["document"], &rendered["reader"]["document"]].map(|document| {
        let text = document.to_string();
        assert!(text.contains("Hello"), "{text}");
        assert!(!text.contains("cid:"), "{text}");
        text.matches(&picture).count()
    })
}

async fn downloads(peer: &Peer) -> Vec<String> {
    peer.report()
        .await
        .as_array()
        .unwrap()
        .iter()
        .filter(|request| request["method"] == "GET")
        .map(|request| request["path"].as_str().unwrap().to_owned())
        .collect()
}

fn account() -> crate::mail::tests::AccountFixture {
    account_fixture(json!({"version":1,"activeId":ACCOUNT,
        "accounts":[{"provider":"jmap","email":"user@example.test"}]}))
}

#[tokio::test]
async fn a_jmap_message_draws_its_own_pictures_and_downloads_them_once() {
    if isolated() {
        return;
    }
    let _fixture = account();
    let (peer, session) = Peer::start("pictures", true).await;
    let opened = open(&session, "e1", json!({"pictures":true})).await;
    assert_eq!(drawn(&opened), [1, 1], "Original and Reading");
    assert_eq!(downloads(&peer).await, ["/blob/logo"]);
    // The cached message keeps the picture: neither a cached reopen nor the
    // live read behind it downloads it again.
    for step in [
        json!({"cacheOnly":true}),
        json!({}),
        json!({"cacheOnly":true}),
    ] {
        let again = open(&session, "e1", step).await;
        assert_eq!(drawn(&again), [1, 1]);
        assert!(again.get("picturesPending").is_none());
    }
    assert_eq!(downloads(&peer).await, ["/blob/logo"]);
}

#[tokio::test]
async fn the_text_never_waits_for_a_picture() {
    if isolated() {
        return;
    }
    let _fixture = account();
    let (peer, session) = Peer::start("pictures", true).await;
    let text = open(&session, "e1", json!({})).await;
    assert_eq!(drawn(&text), [0, 0]);
    assert_eq!(text["picturesPending"], true);
    assert!(downloads(&peer).await.is_empty());
    let read = peer.report().await.as_array().unwrap().len();
    let pictures = open(&session, "e1", json!({"pictures":true})).await;
    assert_eq!(drawn(&pictures), [1, 1]);
    assert_eq!(
        peer.report().await.as_array().unwrap().len(),
        read + 1,
        "only the picture is asked for, not the message again"
    );
}

#[tokio::test]
async fn a_picture_the_html_does_not_show_is_never_requested() {
    if isolated() {
        return;
    }
    let _fixture = account();
    let (peer, session) = Peer::start("pictures", true).await;
    let opened = open(&session, "unnamed", json!({})).await;
    assert!(opened.get("picturesPending").is_none());
    let read = peer.report().await.as_array().unwrap().len();
    let opened = open(&session, "unnamed", json!({"pictures":true})).await;
    assert_eq!(drawn(&opened), [0, 0]);
    assert_eq!(peer.report().await.as_array().unwrap().len(), read);
}

#[tokio::test]
async fn a_failed_or_oversized_picture_is_dropped_and_the_message_still_opens() {
    if isolated() {
        return;
    }
    let _fixture = account();
    let (peer, session) = Peer::start("pictures", true).await;
    let opened = open(&session, "partial", json!({"pictures":true})).await;
    assert_eq!(drawn(&opened), [1, 1], "the picture that arrived");
    let mut asked = downloads(&peer).await;
    asked.sort();
    assert_eq!(
        asked,
        ["/blob/gone", "/blob/logo"],
        "a picture too large to draw is not downloaded"
    );
    // The refused download was one picture's, not the account's sign-in.
    assert_eq!(drawn(&open(&session, "e1", json!({})).await), [0, 0]);
}
