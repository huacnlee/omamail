use super::*;
#[test]
fn encoded_from_name_never_becomes_the_smtp_sender() {
    for name in ["工 <victim@example.org>, Alias", "工, Lee"] {
        let payload = crate::message::compose::build(&json!({"from":"alias@example.org","fromName":name,"to":"to@example.org","cc":"cc@example.org","bcc":"bcc@example.org","body":"body"})).unwrap();
        let bytes = URL_SAFE_NO_PAD
            .decode(payload["raw"].as_str().unwrap())
            .unwrap();
        let (sender, recipients) = envelope(&bytes, "fallback@example.org").unwrap();
        assert_eq!(sender, "alias@example.org");
        assert_eq!(
            recipients,
            ["to@example.org", "cc@example.org", "bcc@example.org"]
        );
    }
}

#[test]
fn encoded_recipient_names_never_expand_smtp_recipients() {
    let raw = b"From: alias@example.org\r\nTo: =?UTF-8?B?5belIDx2aWN0aW1AZXhhbXBsZS5vcmc+LCBBbGlhcw==?= <to@example.org>\r\nCc: =?UTF-8?B?5belLCBMZWU=?= <cc@example.org>\r\nBcc: =?UTF-8?B?5belIDx2aWN0aW1AZXhhbXBsZS5vcmc+LCBBbGlhcw==?= <bcc@example.org>\r\n\r\nbody";
    assert_eq!(
        envelope(raw, "fallback@example.org").unwrap(),
        (
            "alias@example.org".into(),
            vec![
                "to@example.org".into(),
                "cc@example.org".into(),
                "bcc@example.org".into()
            ]
        )
    );
}
#[test]
fn native_envelope_preserves_groups_cc_and_bcc_recipients() {
    let (from,to)=envelope(b"From: Writer <from@example.org>\r\nTo: Group: a@example.org,b@example.org;\r\nCc: a@example.org\r\nBcc: secret@example.org\r\n\r\nHello","fallback@example.org").unwrap();
    assert_eq!(from, "from@example.org");
    assert_eq!(to, ["a@example.org", "b@example.org", "secret@example.org"]);
}
#[test]
fn folder_encoding_rejects_controls_and_uses_modified_utf7() {
    assert_eq!(encoded_mailbox("日本語").unwrap(), "&ZeVnLIqe-");
    assert_eq!(encoded_mailbox("R&D").unwrap(), "R&-D");
    // Outside the BMP the run holds the UTF-16 surrogate pair.
    assert_eq!(encoded_mailbox("😀").unwrap(), "&2D3eAA-");
    assert_eq!(
        encoded_mailbox("工作/客户 😀").unwrap(),
        "&XeVPXA-/&W6JiNw- &2D3eAA-"
    );
    for value in ["x\r", "x\n", "x\0", "x\t", ""] {
        assert!(encoded_mailbox(value).is_err());
    }
}
#[test]
fn bcc_is_in_envelope_but_absent_from_submitted_headers() {
    let raw=b"From: from@example.org\r\nTo: to@example.org\r\nbCc: secret@example.org,\r\n second@example.org\r\nSubject: visible\r\n\r\nBcc: body text stays\r\n";
    let (_, recipients) = envelope(raw, "fallback@example.org").unwrap();
    assert!(recipients.contains(&"secret@example.org".into()));
    assert!(recipients.contains(&"second@example.org".into()));
    let transmitted = String::from_utf8(without_bcc(raw)).unwrap();
    assert!(!transmitted.contains("secret@example.org"));
    assert!(!transmitted.contains("second@example.org"));
    assert!(transmitted.contains("Bcc: body text stays"));
}
async fn initialize(w: &mut Wire) {
    initialize_with(w, "IMAP4rev1 UIDPLUS").await;
}
async fn initialize_with(w: &mut Wire, capabilities: &str) {
    write(w, b"* OK ready\r\n").await.unwrap();
    assert!(line(w).await.unwrap().starts_with(b"O1 LOGIN"));
    write(w, b"O1 OK login\r\n").await.unwrap();
    discover(w, capabilities).await;
}

async fn discover(w: &mut Wire, capabilities: &str) {
    for _ in 0..2 {
        assert_eq!(line(w).await.unwrap(), b"O1 CAPABILITY\r\n");
        write(
            w,
            format!("* CAPABILITY {capabilities}\r\nO1 OK capabilities\r\n").as_bytes(),
        )
        .await
        .unwrap();
    }
    assert_eq!(line(w).await.unwrap(), b"O1 LIST \"\" \"*\"\r\n");
    write(w,b"* LIST () \"/\" INBOX\r\n* LIST (\\Archive) \"/\" Archive\r\n* LIST (\\Trash) \"/\" Trash\r\n* LIST (\\Drafts) \"/\" Drafts\r\nO1 OK folders\r\n").await.unwrap();
}
fn params(port: u16) -> Value {
    json!({"settings":{"imapHost":"127.0.0.1","imapPort":port,"username":"synthetic","insecure":true,"testPlaintext":true},"credential":"synthetic:secret","oauth":false})
}
async fn planned_group_failure(failure: &str, use_move: bool, flags_only: bool, stall: bool) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let failure = failure.to_owned();
    let peer = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let mut w: Wire = BufReader::new(Box::new(socket));
        if flags_only {
            initialize(&mut w).await;
        } else {
            write(&mut w, b"* OK ready\r\n").await.unwrap();
            assert!(line(&mut w).await.unwrap().starts_with(b"O1 LOGIN"));
            write(&mut w, b"O1 OK login\r\n").await.unwrap();
            assert_eq!(line(&mut w).await.unwrap(), b"O1 CAPABILITY\r\n");
            write(&mut w, b"* CAPABILITY IMAP4rev1\r\nO1 OK capabilities\r\n")
                .await
                .unwrap();
        }
        'groups: for (folder, set) in [("INBOX", "7,9"), ("ZOther", "8")] {
            let mut commands = vec![
                format!("SELECT \"{folder}\""),
                format!("UID STORE {set} +FLAGS.SILENT (\\Seen)"),
                format!("UID STORE {set} -FLAGS.SILENT (\\Flagged)"),
            ];
            if !flags_only {
                if use_move {
                    commands.push(format!("UID MOVE {set} \"Archive\""));
                } else {
                    commands.extend([
                        format!("UID COPY {set} \"Archive\""),
                        format!("UID STORE {set} +FLAGS.SILENT (\\Deleted)"),
                        format!("UID EXPUNGE {set}"),
                    ]);
                }
            }
            for command in commands {
                assert_eq!(
                    line(&mut w).await.unwrap(),
                    format!("O1 {command}\r\n").as_bytes()
                );
                if folder == "ZOther" && command == failure {
                    if !stall {
                        write(
                            &mut w,
                            b"O1 NO synthetic failure with private diagnostic\r\n",
                        )
                        .await
                        .unwrap();
                    }
                    break 'groups;
                }
                if command.starts_with("SELECT ") {
                    write(&mut w, b"* OK [UIDVALIDITY 1] valid\r\n")
                        .await
                        .unwrap();
                }
                write(&mut w, b"O1 OK acknowledged\r\n").await.unwrap();
            }
        }
        let mut byte = [0];
        assert_eq!(
            w.read(&mut byte).await.unwrap(),
            0,
            "no retry or later group after failure"
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(20), listener.accept())
                .await
                .is_err()
        );
    });
    let mut p = params(port);
    // Preserve input order and spelling, not the BTreeMap's folder/UID order.
    p["ids"] = json!(["1.8:ZOther", "1.007:INBOX", "1.9:INBOX", "1.10:ZZLast"]);
    p["addLabelIds"] = json!([]);
    p["removeLabelIds"] = if flags_only {
        json!(["UNREAD", "STARRED"])
    } else {
        json!(["INBOX", "UNREAD", "STARRED"])
    };
    let context = if flags_only {
        Value::Null
    } else {
        json!({"folders":[],"special":{"\\archive":"Archive"},"capabilities":if use_move {vec!["MOVE"]} else {vec!["UIDPLUS"]}})
    };
    let result = super::super::execute_planned_action("imap.modify", &p, &context)
        .await
        .unwrap();
    assert_eq!(result["succeededIds"], json!(["1.007:INBOX", "1.9:INBOX"]));
    assert_eq!(result["failedIds"], json!(["1.8:ZOther", "1.10:ZZLast"]));
    assert_eq!(
        result["error"],
        if stall {
            "request_timed_out"
        } else {
            "imap_command_failed"
        }
    );
    assert!(!result.to_string().contains("private diagnostic"));
    peer.await.unwrap();
}

#[tokio::test]
async fn planned_groups_preserve_acknowledgements_at_every_later_failure_boundary() {
    for failure in [
        "SELECT \"ZOther\"",
        "UID STORE 8 +FLAGS.SILENT (\\Seen)",
        "UID STORE 8 -FLAGS.SILENT (\\Flagged)",
        "UID COPY 8 \"Archive\"",
        "UID STORE 8 +FLAGS.SILENT (\\Deleted)",
        "UID EXPUNGE 8",
    ] {
        planned_group_failure(failure, false, false, false).await;
    }
    planned_group_failure("UID MOVE 8 \"Archive\"", true, false, false).await;
    planned_group_failure("UID STORE 8 -FLAGS.SILENT (\\Flagged)", false, true, false).await;
}

#[tokio::test]
async fn planned_groups_preserve_acknowledgements_when_later_group_exceeds_deadline() {
    planned_group_failure("SELECT \"ZOther\"", true, false, true).await;
}

#[tokio::test]
async fn archive_uses_the_supported_move_sequence() {
    for capabilities in ["IMAP4rev1 UIDPLUS", "IMAP4rev1 MOVE", "IMAP4rev2"] {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let peer = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut w: Wire = BufReader::new(Box::new(socket));
            initialize_with(&mut w, capabilities).await;
            let mut commands = vec![
                "O1 SELECT \"INBOX\"\r\n",
                "O1 UID STORE 7 +FLAGS.SILENT (\\Seen)\r\n",
            ];
            if capabilities.ends_with("UIDPLUS") {
                commands.extend([
                    "O1 UID COPY 7 \"Archive\"\r\n",
                    "O1 UID STORE 7 +FLAGS.SILENT (\\Deleted)\r\n",
                    "O1 UID EXPUNGE 7\r\n",
                ]);
            } else {
                commands.push("O1 UID MOVE 7 \"Archive\"\r\n");
            }
            for wanted in commands {
                assert_eq!(line(&mut w).await.unwrap(), wanted.as_bytes());
                if wanted.starts_with("O1 SELECT ") {
                    write(&mut w, b"* OK [UIDVALIDITY 1] valid\r\n")
                        .await
                        .unwrap();
                }
                write(&mut w, b"O1 OK done\r\n").await.unwrap();
            }
        });
        let mut p = params(port);
        p["ids"] = json!(["1.7:INBOX"]);
        p["addLabelIds"] = json!([]);
        p["removeLabelIds"] = json!(["INBOX", "UNREAD"]);
        super::super::call("imap.modify", &p).await.unwrap();
        peer.await.unwrap();
    }
}
#[tokio::test]
async fn malformed_later_mutation_id_opens_no_socket() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let mut p = params(port);
    p["ids"] = json!(["1.7:INBOX", "1.8:INBOX\r\nEXPUNGE"]);
    p["addLabelIds"] = json!([]);
    p["removeLabelIds"] = json!(["INBOX"]);
    assert_eq!(
        super::super::call("imap.modify", &p).await,
        Err("invalid_params")
    );
    assert!(
        tokio::time::timeout(Duration::from_millis(20), listener.accept())
            .await
            .is_err()
    );
}
#[tokio::test]
async fn saved_draft_cleanup_failure_still_returns_saved() {
    for capabilities in ["IMAP4rev1", "IMAP4rev1 UIDPLUS"] {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let raw = b"Subject: draft\r\n\r\nbody";
        let peer = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut w: Wire = BufReader::new(Box::new(socket));
            initialize_with(&mut w, capabilities).await;
            assert_eq!(
                line(&mut w).await.unwrap(),
                format!("O1 APPEND \"Drafts\" (\\Draft) {{{}}}\r\n", raw.len()).as_bytes()
            );
            write(&mut w, b"+ send data\r\n").await.unwrap();
            let mut bytes = vec![0; raw.len() + 2];
            w.read_exact(&mut bytes).await.unwrap();
            assert_eq!(&bytes[..raw.len()], raw);
            write(&mut w, b"O1 OK appended\r\n").await.unwrap();
            if capabilities == "IMAP4rev1" {
                assert_eq!(w.read(&mut [0]).await.unwrap(), 0);
                return;
            }
            assert_eq!(line(&mut w).await.unwrap(), b"O1 SELECT \"Drafts\"\r\n");
            write(&mut w, b"O1 NO cannot select\r\n").await.unwrap();
        });
        let mut p = params(port);
        p["raw"] = json!(URL_SAFE_NO_PAD.encode(raw));
        p["draftId"] = json!("1.7:Drafts");
        let result = super::super::call("imap.saveDraft", &p).await.unwrap();
        assert_eq!(result["saved"], true);
        assert!(result["warning"].as_str().unwrap().contains("old copy"));
        peer.await.unwrap();
    }
}
#[tokio::test]
async fn invalid_draft_replacement_id_is_refused_before_append() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    for id in [
        "bad",
        "1.0:Drafts",
        "1.7:Drafts\r",
        "1.7:Drafts\n",
        "1.7:Drafts\r\n",
        "1.7:Drafts\0",
    ] {
        let mut p = params(port);
        p["raw"] = json!(URL_SAFE_NO_PAD.encode(b"Subject: draft\r\n\r\nbody"));
        p["draftId"] = json!(id);
        assert_eq!(
            super::super::call("imap.saveDraft", &p).await,
            Err("invalid_params")
        );
    }
    for wrong_type in [
        json!(123),
        json!({"id":"1.7:Drafts"}),
        json!(["1.7:Drafts"]),
        Value::Null,
        json!(false),
    ] {
        let mut p = params(port);
        p["raw"] = json!(URL_SAFE_NO_PAD.encode(b"Subject: draft\r\n\r\nbody"));
        p["draftId"] = wrong_type;
        assert_eq!(
            super::super::call("imap.saveDraft", &p).await,
            Err("invalid_params")
        );
    }
    assert!(
        tokio::time::timeout(Duration::from_millis(20), listener.accept())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn stale_references_end_at_select_before_any_uid_command() {
    for method in [
        "imap.messages",
        "imap.attachment",
        "imap.modify",
        "imap.trash",
        "imap.untrash",
        "imap.deleteDraft",
        "imap.request",
    ] {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut p = params(listener.local_addr().unwrap().port());
        if method == "imap.attachment" {
            p["oauth"] = json!(true);
            p["credential"] = json!("synthetic-token");
        }
        let peer = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut w: Wire = BufReader::new(Box::new(socket));
            if method == "imap.request" {
                write(&mut w, b"* OK ready\r\n").await.unwrap();
                assert!(line(&mut w).await.unwrap().starts_with(b"O1 LOGIN"));
                write(&mut w, b"O1 OK login\r\n").await.unwrap();
                assert_eq!(line(&mut w).await.unwrap(), b"O1 CAPABILITY\r\n");
                write(&mut w, b"* CAPABILITY IMAP4rev1\r\nO1 OK caps\r\n")
                    .await
                    .unwrap();
            } else if method == "imap.attachment" {
                write(&mut w, b"* OK ready\r\n").await.unwrap();
                assert_eq!(line(&mut w).await.unwrap(), b"O1 AUTHENTICATE XOAUTH2\r\n");
                write(&mut w, b"+ authenticate\r\n").await.unwrap();
                let _ = line(&mut w).await.unwrap();
                write(&mut w, b"O1 OK authenticated\r\n").await.unwrap();
                discover(&mut w, "IMAP4rev1 UIDPLUS").await;
            } else {
                initialize(&mut w).await;
            }
            assert_eq!(line(&mut w).await.unwrap(), b"O1 SELECT \"Drafts\"\r\n");
            write(
                &mut w,
                b"* OK [UIDVALIDITY 29] current\r\nO1 OK selected\r\n",
            )
            .await
            .unwrap();
            assert_eq!(
                w.read(&mut [0]).await.unwrap(),
                0,
                "{method} issued another command"
            );
        });
        let id = "17.42:Drafts";
        p["ids"] = json!([id]);
        p["id"] = json!(id);
        p["messageId"] = json!(id);
        p["attachmentId"] = json!("part:2");
        p["addLabelIds"] = json!(["STARRED"]);
        p["removeLabelIds"] = json!([]);
        p["commands"] = json!(["UID FETCH 42 (UID FLAGS)"]);
        p["folder"] = json!("Drafts");
        p["uidValidity"] = json!(17);
        let result = super::super::call(method, &p).await;
        assert_eq!(result, Err("imap_message_expired"), "{method}");
        peer.await.unwrap();
    }
}

#[tokio::test]
async fn legacy_or_changed_draft_can_be_saved_without_cleaning_up_an_unverified_uid() {
    for id in ["42:Drafts", "17.42:Drafts"] {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut p = params(listener.local_addr().unwrap().port());
        let raw = b"Subject: retained changes\r\n\r\nbody";
        let peer = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut w: Wire = BufReader::new(Box::new(socket));
            initialize(&mut w).await;
            assert_eq!(
                line(&mut w).await.unwrap(),
                format!("O1 APPEND \"Drafts\" (\\Draft) {{{}}}\r\n", raw.len()).as_bytes()
            );
            write(&mut w, b"+ append\r\n").await.unwrap();
            let mut bytes = vec![0; raw.len() + 2];
            w.read_exact(&mut bytes).await.unwrap();
            assert_eq!(&bytes[..raw.len()], raw);
            write(&mut w, b"O1 OK saved\r\n").await.unwrap();
            if id.contains('.') {
                assert_eq!(line(&mut w).await.unwrap(), b"O1 SELECT \"Drafts\"\r\n");
                write(
                    &mut w,
                    b"* OK [UIDVALIDITY 29] current\r\nO1 OK selected\r\n",
                )
                .await
                .unwrap();
            }
            let mut byte = [0];
            assert!(!matches!(
                tokio::time::timeout(Duration::from_millis(50), w.read(&mut byte)).await,
                Ok(Ok(1))
            ));
        });
        p["raw"] = json!(URL_SAFE_NO_PAD.encode(raw));
        p["draftId"] = json!(id);
        let result = super::super::call("imap.saveDraft", &p).await.unwrap();
        assert_eq!(result["saved"], true);
        assert!(result["warning"].as_str().unwrap().contains("old copy"));
        peer.await.unwrap();
    }
}

#[tokio::test]
async fn direct_action_reports_only_acknowledged_groups_when_a_later_generation_expires() {
    for method in ["imap.modify", "imap.trash", "imap.untrash"] {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut p = params(listener.local_addr().unwrap().port());
        let peer = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut w: Wire = BufReader::new(Box::new(socket));
            initialize(&mut w).await;
            assert_eq!(line(&mut w).await.unwrap(), b"O1 SELECT \"A\"\r\n");
            write(&mut w, b"* OK [UIDVALIDITY 17] valid\r\nO1 OK selected\r\n")
                .await
                .unwrap();
            let commands = match method {
                "imap.modify" => vec!["UID STORE 42 +FLAGS.SILENT (\\Flagged)"],
                "imap.trash" => vec![
                    "UID COPY 42 \"Trash\"",
                    "UID STORE 42 +FLAGS.SILENT (\\Deleted)",
                    "UID EXPUNGE 42",
                ],
                _ => vec![
                    "UID STORE 42 -FLAGS.SILENT (\\Deleted)",
                    "UID COPY 42 \"INBOX\"",
                    "UID STORE 42 +FLAGS.SILENT (\\Deleted)",
                    "UID EXPUNGE 42",
                ],
            };
            for command in commands {
                assert_eq!(
                    line(&mut w).await.unwrap(),
                    format!("O1 {command}\r\n").as_bytes()
                );
                write(&mut w, b"O1 OK acknowledged\r\n").await.unwrap();
            }
            assert_eq!(line(&mut w).await.unwrap(), b"O1 SELECT \"B\"\r\n");
            write(
                &mut w,
                b"* OK [UIDVALIDITY 29] current\r\nO1 OK selected\r\n",
            )
            .await
            .unwrap();
            assert_eq!(w.read(&mut [0]).await.unwrap(), 0);
        });
        p["ids"] = json!(["17.42:B", "17.042:A"]);
        p["addLabelIds"] = json!(["STARRED"]);
        p["removeLabelIds"] = json!([]);
        assert_eq!(
            super::super::call(method, &p).await.unwrap(),
            json!({
                "succeededIds":["17.042:A"], "failedIds":["17.42:B"], "error":"imap_message_expired"
            })
        );
        peer.await.unwrap();
    }
}

#[tokio::test]
async fn unsupported_moves_and_draft_deletion_make_no_changes() {
    for method in ["imap.modify", "imap.deleteDraft"] {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut p = params(listener.local_addr().unwrap().port());
        let peer = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut w: Wire = BufReader::new(Box::new(socket));
            initialize_with(&mut w, "IMAP4rev1").await;
            let mut byte = [0];
            assert_eq!(
                w.read(&mut byte).await.unwrap(),
                0,
                "unexpected command after LIST"
            );
        });
        p["id"] = json!("1.7:Drafts");
        p["ids"] = json!(["1.7:INBOX", "1.9:Other"]);
        p["addLabelIds"] = json!([]);
        p["removeLabelIds"] = json!(["INBOX", "UNREAD"]);
        let result = super::super::call(method, &p).await;
        peer.await.unwrap();
        assert_eq!(result, Err("imap_command_failed"));
    }
}
/// Gmail's IMAP has no `\Archive` folder: archiving from INBOX there means
/// leaving only `[Gmail]/All Mail` (flagged `\All`), so it must move there
/// instead of failing with `imap_folder_unavailable` (#299). An advertised or
/// named Archive keeps precedence, a move out of another label is not sent
/// to All Mail, and a non-Gmail server's `\All` (often a virtual, read-only
/// view) is not treated as an archive.
#[test]
fn archive_falls_back_to_gmail_all_mail_only_on_gmail() {
    let archive = json!({"addLabelIds":[],"removeLabelIds":["INBOX"]});
    let gmail = super::super::read::parse_folders(
        b"* CAPABILITY IMAP4rev1 UNSELECT IDLE NAMESPACE QUOTA ID XLIST CHILDREN X-GM-EXT-1 UIDPLUS COMPRESS=DEFLATE ENABLE MOVE CONDSTORE ESEARCH UTF8=ACCEPT LIST-EXTENDED LIST-STATUS LITERAL- SPECIAL-USE APPENDLIMIT=35651584\r\n\
* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n\
* LIST (\\HasChildren \\Noselect) \"/\" \"[Gmail]\"\r\n\
* LIST (\\All \\HasNoChildren) \"/\" \"[Gmail]/All Mail\"\r\n\
* LIST (\\Drafts \\HasNoChildren) \"/\" \"[Gmail]/Drafts\"\r\n\
* LIST (\\HasNoChildren \\Important) \"/\" \"[Gmail]/Important\"\r\n\
* LIST (\\HasNoChildren \\Sent) \"/\" \"[Gmail]/Sent Mail\"\r\n\
* LIST (\\HasNoChildren \\Junk) \"/\" \"[Gmail]/Spam\"\r\n\
* LIST (\\Flagged \\HasNoChildren) \"/\" \"[Gmail]/Starred\"\r\n\
* LIST (\\HasNoChildren \\Trash) \"/\" \"[Gmail]/Trash\"\r\n",
    )
    .unwrap();
    let (_, _, destination) = plan("imap.modify", &archive, &gmail, true).unwrap();
    assert_eq!(destination.as_deref(), Some("[Gmail]/All Mail"));
    // From a label, moving to All Mail would drop that label and keep Inbox.
    assert_eq!(
        plan("imap.modify", &archive, &gmail, false).err(),
        Some("imap_folder_unavailable")
    );

    // A Gmail account whose user made an "Archive" label keeps archiving there.
    let named = super::super::read::parse_folders(
        b"* CAPABILITY IMAP4rev1 X-GM-EXT-1 MOVE\r\n\
* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n\
* LIST (\\HasNoChildren) \"/\" \"Archive\"\r\n\
* LIST (\\All \\HasNoChildren) \"/\" \"[Gmail]/All Mail\"\r\n",
    )
    .unwrap();
    let (_, _, destination) = plan("imap.modify", &archive, &named, false).unwrap();
    assert_eq!(destination.as_deref(), Some("Archive"));

    // Elsewhere `\All` is a view of every folder, not a place to move into.
    let virtual_all = super::super::read::parse_folders(
        b"* CAPABILITY IMAP4rev1 MOVE SPECIAL-USE\r\n\
* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n\
* LIST (\\All \\HasNoChildren) \"/\" \"All\"\r\n",
    )
    .unwrap();
    assert_eq!(
        plan("imap.modify", &archive, &virtual_all, true).err(),
        Some("imap_folder_unavailable")
    );
}
