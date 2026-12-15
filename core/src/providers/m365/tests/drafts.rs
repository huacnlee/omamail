//! Drafts on the server: `m365.saveDraft` creates one from MIME and then removes the copy it replaces,
//! `m365.deleteDraft` removes only what is a draft.

use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use std::time::Duration;

use serde_json::json;

use super::{Resp, Role, World, err, inbox, isolated, oid, ok};

fn mime() -> Vec<u8> {
    b"From: alice@example.org\r\nTo: bob@example.org\r\nBcc: blind@example.org\r\nSubject: Plan\r\nMIME-Version: 1.0\r\nContent-Type: text/plain\r\n\r\nNot yet\r\n".to_vec()
}

/// The Graph requests that were not listings or folder lookups, as `METHOD path`.
fn writes(world: &World) -> Vec<String> {
    world
        .fake
        .graph()
        .iter()
        .filter(|r| !r.path.contains("/mailFolders/"))
        .map(|r| format!("{} {}", r.method, r.path))
        .collect()
}

#[tokio::test]
async fn native_reply_is_saved_in_the_original_conversation_without_sending() {
    isolated!();
    let world = World::new().await;
    inbox(&world, 1);
    let original = super::gid(1);
    let path = format!("/v1.0/me/messages/{original}/createReply");
    let raw = URL_SAFE_NO_PAD.encode(mime());
    let saved = ok!(world, "m365.createReply", {"id": oid(1), "raw": raw});
    assert_eq!(writes(&world), [format!("POST {path}")]);
    let create = &world.fake.graph()[0];
    assert_eq!(create.header("content-type"), Some("text/plain"));
    assert_eq!(create.header("prefer"), Some("IdType=\"ImmutableId\""));
    assert_eq!(STANDARD.decode(&create.body).unwrap(), mime());

    let inbox = ok!(world, "m365.list", {"query": "role:inbox", "limit": 10});
    let drafts = ok!(world, "m365.list", {"query": "role:drafts", "limit": 10});
    let parent = &inbox["rows"][0];
    let draft = &drafts["rows"][0];
    let read = ok!(world, "m365.read", {"id": oid(1), "full": true});
    assert_eq!(read["providerConversationId"], "fixture-conversation");
    // The fake includes all fields, but Graph only returns the ones we select.
    let requests = world.fake.graph();
    for path in [
        format!("/v1.0/me/messages/{original}"),
        "/v1.0/me/mailFolders/drafts/messages".into(),
    ] {
        let request = requests.iter().find(|r| r.path == path).unwrap();
        assert!(
            request
                .param("$select")
                .unwrap()
                .split(',')
                .any(|s| s == "conversationId")
        );
    }
    assert_eq!(parent["id"], oid(1));
    assert_eq!(draft["id"], saved["id"]);
    assert_ne!(draft["id"], parent["id"]);
    assert_eq!(draft["providerConversationId"], "fixture-conversation");
    assert_eq!(
        draft["providerConversationId"],
        parent["providerConversationId"]
    );
    assert!(
        draft["labelIds"]
            .as_array()
            .unwrap()
            .contains(&json!("DRAFT"))
    );
    assert!(world.fake.state().sent.is_empty());

    ok!(world, "m365.deleteDraft", {"id": saved["id"]});
    assert_eq!(world.fake.state().msgs.len(), 1);
    assert_eq!(world.fake.state().msg(1).id, original);
}

#[tokio::test]
async fn native_reply_refuses_foreign_ids_and_never_replays_an_uncertain_write() {
    isolated!();
    let world = World::new().await;
    inbox(&world, 1);
    world.warm_token().await;
    let raw = URL_SAFE_NO_PAD.encode(mime());
    assert_eq!(
        err!(world, "m365.createReply", {"id": "1:Inbox", "raw": raw}),
        "invalid_params"
    );
    assert!(world.fake.graph().is_empty());

    // The authenticated /me mailbox does not own this otherwise valid id.
    assert_eq!(
        err!(world, "m365.createReply", {"id": oid(99), "raw": raw}),
        "m365_message_not_found"
    );
    assert_eq!(world.fake.state().msgs.len(), 1);

    world.deadlines(300, 2000);
    for response in [
        || Resp::status(503).with("Retry-After", "1"),
        || Resp::Stall,
        || Resp::status(201),
        || Resp::UnfinishedBody(201, false),
        || Resp::json(201, json!({"id": super::gid(1), "isDraft": true})),
        || Resp::json(201, json!({"id": super::gid(2), "isDraft": false})),
        || Resp::json(200, json!({"id": super::gid(2), "isDraft": true})),
    ] {
        world
            .fake
            .hook(move |req| req.path.ends_with("/createReply").then(response));
        let before = writes(&world).len();
        assert_eq!(
            err!(world, "m365.createReply", {"id": oid(1), "raw": raw}),
            "m365_draft_unconfirmed"
        );
        assert_eq!(
            writes(&world)[before..],
            [format!(
                "POST /v1.0/me/messages/{}/createReply",
                super::gid(1)
            )]
        );
    }
    assert!(world.fake.state().sent.is_empty());
}

#[tokio::test]
async fn a_reply_refreshes_an_expired_token_and_creates_one_unsent_draft() {
    isolated!();
    let world = World::new().await;
    inbox(&world, 1);
    world.fake.hook(|req| {
        (req.path.ends_with("/createReply")
            && req.header("authorization") == Some("Bearer access-1"))
        .then(|| Resp::status(401))
    });
    let raw = URL_SAFE_NO_PAD.encode(mime());
    let saved = ok!(world, "m365.createReply", {"id": oid(1), "raw": raw});
    let path = format!("POST /v1.0/me/messages/{}/createReply", super::gid(1));
    assert_eq!(writes(&world), [path.clone(), path]);
    let requests = world.fake.graph();
    assert_ne!(
        requests[0].header("authorization"),
        requests[1].header("authorization")
    );
    assert_eq!(requests[0].body, requests[1].body);
    let state = world.fake.state();
    assert_eq!(state.issued, 2);
    assert_eq!(state.msgs.len(), 2);
    assert_eq!(state.msgs[1].folder, Role::Drafts);
    assert_eq!(state.msgs[1].conversation, state.msgs[0].conversation);
    assert_eq!(
        saved["id"],
        super::super::ids::encode(&state.msgs[1].id).unwrap()
    );
    assert!(state.sent.is_empty());
}

#[tokio::test]
async fn a_reply_stops_after_a_second_token_refusal_or_first_throttle() {
    isolated!();
    let world = World::new().await;
    inbox(&world, 1);
    let raw = URL_SAFE_NO_PAD.encode(mime());
    for (status, error, attempts) in [(401, "m365_auth_failed", 2), (429, "m365_throttled", 1)] {
        world.fake.hook(move |req| {
            req.path
                .ends_with("/createReply")
                .then(|| Resp::status(status))
        });
        let before = writes(&world).len();
        assert_eq!(
            err!(world, "m365.createReply", {"id": oid(1), "raw": raw}),
            error
        );
        assert_eq!(writes(&world).len() - before, attempts, "HTTP {status}");
        assert_eq!(world.fake.state().msgs.len(), 1);
    }
    assert!(world.fake.state().sent.is_empty());
}

#[tokio::test]
async fn a_draft_is_saved_as_mime_and_the_copy_it_replaces_goes_only_once_it_exists() {
    isolated!();
    let world = World::new().await;
    inbox(&world, 1);
    world.fake.state().add(5, Role::Drafts, "Old draft");
    let raw = URL_SAFE_NO_PAD.encode(mime());
    let saved = ok!(world, "m365.saveDraft", {"raw": raw, "draftId": oid(5)});
    let new = world
        .fake
        .state()
        .msgs
        .iter()
        .find(|m| m.subject == "Draft")
        .map(|m| (m.id.clone(), m.folder, m.mime.clone()))
        .unwrap();
    assert_eq!(
        saved,
        json!({"saved": true, "warning": "", "id": super::super::ids::encode(&new.0).unwrap()})
    );
    // Graph is given the MIME as composed, as base64 text, and the new draft is in Drafts.
    let create = world
        .fake
        .graph()
        .into_iter()
        .find(|r| r.method == "POST" && r.path == "/v1.0/me/messages")
        .unwrap();
    assert_eq!(create.header("content-type"), Some("text/plain"));
    assert_eq!(create.header("prefer"), Some("IdType=\"ImmutableId\""));
    assert_eq!(STANDARD.decode(&create.body).unwrap(), mime());
    assert_eq!((new.1, new.2), (Role::Drafts, mime()));
    // The old copy is asked whether it is a draft, then deleted, after the new one exists.
    let old = format!("/v1.0/me/messages/{}", super::gid(5));
    assert_eq!(
        writes(&world),
        [
            "POST /v1.0/me/messages".to_owned(),
            format!("GET {old}"),
            format!("DELETE {old}")
        ]
    );
    let check = world
        .fake
        .graph()
        .into_iter()
        .find(|r| r.path == old)
        .unwrap();
    assert_eq!(check.param("$select"), Some("isDraft,parentFolderId"));
    assert!(
        !world
            .fake
            .state()
            .msgs
            .iter()
            .any(|m| m.subject == "Old draft")
    );
    // With nothing to replace, nothing else is asked.
    let before = writes(&world).len();
    let saved = ok!(world, "m365.saveDraft", {"raw": raw});
    assert_eq!(saved["warning"], "");
    assert_eq!(
        writes(&world)[before..],
        ["POST /v1.0/me/messages".to_owned()]
    );
}

#[tokio::test]
async fn a_saved_draft_whose_old_copy_stays_is_a_warning_and_a_failed_save_removes_nothing() {
    isolated!();
    let world = World::new().await;
    inbox(&world, 1);
    world.fake.state().add(5, Role::Drafts, "Old draft");
    let raw = URL_SAFE_NO_PAD.encode(mime());
    // The id names a received message: it is not a draft, so it stays, and the save is still a save.
    let saved = ok!(world, "m365.saveDraft", {"raw": raw, "draftId": oid(1)});
    assert_eq!(saved["saved"], true);
    assert_eq!(
        saved["warning"],
        "The updated draft was saved, but the old copy could not be removed"
    );
    assert!(!writes(&world).iter().any(|w| w.starts_with("DELETE")));
    assert_eq!(world.fake.state().msg(1).folder, Role::Inbox);
    // Graph refuses to delete the old copy: a warning again.
    world
        .fake
        .hook(|req| (req.method == "DELETE").then(|| Resp::status(403)));
    let saved = ok!(world, "m365.saveDraft", {"raw": raw, "draftId": oid(5)});
    assert_eq!(
        (saved["saved"].clone(), saved["warning"] != ""),
        (json!(true), true)
    );
    // A save Graph refuses is a failure, and the draft it would have replaced is left alone.
    world.fake.hook(|req| {
        (req.method == "POST" && req.path == "/v1.0/me/messages").then(|| Resp::status(400))
    });
    let before = writes(&world).len();
    assert_eq!(
        err!(world, "m365.saveDraft", {"raw": raw, "draftId": oid(5)}),
        "m365_invalid_request"
    );
    assert_eq!(
        writes(&world)[before..],
        ["POST /v1.0/me/messages".to_owned()]
    );
    assert!(
        world
            .fake
            .state()
            .msgs
            .iter()
            .any(|m| m.subject == "Old draft")
    );
}

#[tokio::test]
async fn only_a_draft_is_deleted_and_bad_requests_reach_nobody() {
    isolated!();
    let world = World::new().await;
    inbox(&world, 1);
    world.fake.state().add(5, Role::Drafts, "Old draft");
    assert_eq!(
        err!(world, "m365.deleteDraft", {"id": oid(1)}),
        "m365_not_a_draft"
    );
    assert_eq!(world.fake.state().msg(1).folder, Role::Inbox);
    assert!(!writes(&world).iter().any(|w| w.starts_with("DELETE")));
    assert_eq!(ok!(world, "m365.deleteDraft", {"id": oid(5)}), json!({}));
    assert_eq!(
        writes(&world)[1..],
        [
            format!("GET /v1.0/me/messages/{}", super::gid(5)),
            format!("DELETE /v1.0/me/messages/{}", super::gid(5))
        ]
    );
    assert!(
        !world
            .fake
            .state()
            .msgs
            .iter()
            .any(|m| m.subject == "Old draft")
    );
    // What cannot be a draft id or a message is refused before any request.
    let before = world.fake.graph().len();
    let raw = URL_SAFE_NO_PAD.encode(mime());
    for (method, params) in [
        ("m365.deleteDraft", json!({"id": "5:Drafts"})),
        ("m365.deleteDraft", json!({})),
        ("m365.deleteDraft", json!({"id": oid(5), "extra": 1})),
        ("m365.saveDraft", json!({"raw": raw, "draftId": "5:Drafts"})),
        ("m365.saveDraft", json!({"raw": raw, "draftId": 5})),
        ("m365.saveDraft", json!({"raw": "not base64!"})),
        ("m365.saveDraft", json!({"raw": raw, "threadId": "t"})),
    ] {
        assert_eq!(
            world.call(method, params.clone()).await,
            Err("invalid_params"),
            "{method} {params}"
        );
    }
    assert_eq!(world.fake.graph().len(), before);
}

#[tokio::test]
async fn a_save_with_no_answer_may_have_made_a_draft_and_is_never_repeated() {
    isolated!();
    let world = World::new().await;
    world.fake.state().add(5, Role::Drafts, "Old draft");
    world.warm_token().await;
    world.deadlines(300, 2000);
    let raw = URL_SAFE_NO_PAD.encode(mime());
    let posts = |world: &World| {
        world
            .fake
            .graph()
            .iter()
            .filter(|r| r.method == "POST" && r.path == "/v1.0/me/messages")
            .count()
    };
    // A 5xx, a lost answer: Graph may have filed the draft. Said so, sent once, the old copy kept.
    for resp in [|| Resp::status(500), || Resp::status(503), || Resp::Stall] {
        world
            .fake
            .hook(move |req| (req.method == "POST" && req.path == "/v1.0/me/messages").then(resp));
        let before = posts(&world);
        assert_eq!(
            err!(world, "m365.saveDraft", {"raw": raw, "draftId": oid(5)}),
            "m365_draft_unconfirmed"
        );
        assert_eq!(posts(&world), before + 1, "a save is never repeated");
        assert!(!writes(&world).iter().any(|w| w.starts_with("DELETE")));
    }
    // A refusal for its size is a refusal, not a doubt, whatever status carries it, as on a send.
    world.fake.hook(|req| {
        (req.method == "POST" && req.path == "/v1.0/me/messages").then(|| Resp::status(413))
    });
    assert_eq!(
        err!(world, "m365.saveDraft", {"raw": raw}),
        "m365_message_too_large"
    );
    world.fake.hook(|req| {
        (req.method == "POST" && req.path == "/v1.0/me/messages")
            .then(|| Resp::json(500, json!({"error": {"code": "ErrorMessageSizeExceeded"}})))
    });
    assert_eq!(
        err!(world, "m365.saveDraft", {"raw": raw}),
        "m365_message_too_large"
    );
}

#[tokio::test]
async fn a_large_draft_is_given_longer_to_upload_and_a_small_one_is_not() {
    isolated!();
    let world = World::new().await;
    inbox(&world, 1);
    world.warm_token().await;
    world.deadlines(300, 5000);
    let sized = |size: usize| {
        let mut message = mime();
        message.extend(std::iter::repeat_n(b'x', size));
        URL_SAFE_NO_PAD.encode(message)
    };
    // The token is fetched first, so what follows times only the upload.
    assert_eq!(
        ok!(world, "m365.saveDraft", {"raw": sized(10)})["saved"],
        true
    );
    world.fake.hook(|req| {
        (req.method == "POST" && req.path == "/v1.0/me/messages").then(|| {
            Resp::Wait(
                Duration::from_millis(900),
                Box::new(Resp::json(201, json!({"id": super::gid(77)}))),
            )
        })
    });
    assert_eq!(
        err!(world, "m365.saveDraft", {"raw": sized(10)}),
        "m365_draft_unconfirmed"
    );
    let saved = ok!(world, "m365.saveDraft", {"raw": sized(1024 * 1024)});
    assert_eq!(saved["id"], oid(77));
}
