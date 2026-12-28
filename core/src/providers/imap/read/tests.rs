use super::*;
#[test]
fn octet_literals_do_not_create_responses_or_fetch_fields() {
    let raw = b"Subject: test\r\n\r\n* 8 FETCH (UID 999)\r\n\xc3\xa9";
    let data=[format!("* 1 FETCH (UID 42 FLAGS (\\Seen) INTERNALDATE \"11-Sep-2026 12:00:00 +0000\" RFC822.SIZE 100 BODY[] {{{}}}\r\n",raw.len()).as_bytes(),raw,b")\r\nO1 OK done\r\n"].concat();
    let boxes = parse_folders(b"* LIST (\\Inbox) \"/\" INBOX\r\n").unwrap();
    let parsed = parse_messages(&data, "INBOX", 1, true, &boxes).unwrap();
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0]["id"], "1.42:INBOX");
    assert_eq!(parsed[0]["labelIds"], json!(["INBOX"]));
    assert_eq!(parsed[0]["payload"]["headers"][0]["value"], "test");
    assert_eq!(
        fetched_dates(&data)
            .unwrap()
            .keys()
            .copied()
            .collect::<Vec<_>>(),
        [42]
    );
}
#[test]
fn list_handles_literals_noselect_special_use_and_modified_utf7() {
    let boxes=parse_folders(b"* CAPABILITY IMAP4rev1 ID MOVE\r\n* LIST (\\Noselect) \"/\" Root\r\n* LIST (\\Sent) \"/\" {10}\r\nSent Items\r\n* LIST () NIL &ZeVnLIqe-\r\n").unwrap();
    assert_eq!(resolve(&boxes, "\\Sent").unwrap(), "Sent Items");
    assert_eq!(resolve(&boxes, "\\Trash"), Err("imap_folder_unavailable"));
    let value = folders_value(&boxes);
    assert_eq!(value["labels"].as_array().unwrap().len(), 2);
    assert_eq!(value["labels"][1]["name"], "日本語");
    assert_eq!(value["labels"][1]["id"], "&ZeVnLIqe-");
    assert_eq!(value["labels"][1]["rawName"], "&ZeVnLIqe-");
}
#[test]
fn date_pages_are_descending_unique_with_uid_tiebreaker() {
    let dates = BTreeMap::from([(4, 100), (7, 200), (99, 300)]);
    let result = page(&[7, 4, 7, 99], &dates, "INBOX", 1, 1, 2, true);
    assert_eq!(result["ids"], json!(["1.7:INBOX", "1.4:INBOX"]));
    assert_eq!(result["nextPageToken"], "1.3");
    assert_eq!(result["estimate"], 4);
    let dates = fetched_dates(b"* 1 FETCH (UID 1 INTERNALDATE \" 1-Sep-2026 12:00:00 +0200\")\r\n* 2 FETCH (INTERNALDATE \"01-Sep-2026 10:00:00 +0000\" UID 2)\r\n* 3 FETCH (UID 3 INTERNALDATE \"invalid\")\r\n").unwrap();
    assert_eq!(
        page(&[1, 2, 3, 4], &dates, "INBOX", 1, 0, 10, false)["ids"],
        json!(["1.2:INBOX", "1.1:INBOX", "1.4:INBOX", "1.3:INBOX"])
    );
    assert_eq!(
        query("folder:\"Sent Items\" UNSEEN").unwrap(),
        ("Sent Items".into(), "UNSEEN".into())
    );
    assert!(query("folder:INBOX ALL\r\nEXPUNGE").is_err());
    assert_eq!(
        search_uids(b"* SEARCH 10 7 10\r\nO1 OK done\r\n").unwrap(),
        [7, 10]
    );
}
#[test]
fn parser_bounds_nesting_and_truncated_literals() {
    assert!(nodes(&[b'('; 100]).is_err());
    assert!(nodes(b"* LIST () NIL {20}\r\nshort").is_err());
}
async fn greeting(w: &mut Wire) {
    write(w, b"* OK ready\r\n").await.unwrap();
    assert!(line(w).await.unwrap().starts_with(b"O1 LOGIN"));
    write(w, b"O1 OK login\r\n").await.unwrap();
    for _ in 0..2 {
        assert_eq!(line(w).await.unwrap(), b"O1 CAPABILITY\r\n");
        write(w, b"* CAPABILITY IMAP4rev1\r\nO1 OK caps\r\n")
            .await
            .unwrap();
    }
    assert_eq!(line(w).await.unwrap(), b"O1 LIST \"\" \"*\"\r\n");
    write(w, b"* LIST () \"/\" INBOX\r\nO1 OK folders\r\n")
        .await
        .unwrap();
}
async fn select(w: &mut Wire) {
    assert_eq!(line(w).await.unwrap(), b"O1 SELECT \"INBOX\"\r\n");
    write(w, b"* OK [UIDVALIDITY 1] valid\r\nO1 OK selected\r\n")
        .await
        .unwrap();
}
fn params(port: u16) -> Value {
    json!({"settings":super::super::tests::settings(port),"credential":"synthetic:secret","oauth":false,"query":"folder:INBOX UNSEEN","limit":3,"progressive":true,"requestToken":"request-1"})
}
#[tokio::test]
async fn sparse_search_orders_by_date_before_paging_even_when_progressive() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let peer = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut w: Wire = BufReader::new(Box::new(stream));
        greeting(&mut w).await;
        select(&mut w).await;
        for page_index in 0..2 {
            assert_eq!(line(&mut w).await.unwrap(), b"O1 UID FETCH 1:* (UID)\r\n");
            write(&mut w, b"* 1 FETCH (UID 7)\r\n* 2 FETCH (UID 1000)\r\n* 3 FETCH (UID 50000)\r\nO1 OK snapshot\r\n").await.unwrap();
            assert_eq!(
                line(&mut w).await.unwrap(),
                b"O1 UID FETCH 7:50000 (UID INTERNALDATE)\r\n"
            );
            write(&mut w,b"* 1 FETCH (UID 7 INTERNALDATE \"23-Sep-2026 12:00:00 +0000\")\r\n* 2 FETCH (UID 1000 INTERNALDATE \"22-Sep-2026 12:00:00 +0000\")\r\n* 3 FETCH (UID 50000 INTERNALDATE \"21-Sep-2026 12:00:00 +0000\")\r\nO1 OK snapshot\r\n").await.unwrap();
            assert_eq!(
                line(&mut w).await.unwrap(),
                b"O1 UID SEARCH UID 7:50000 UNSEEN\r\n"
            );
            write(&mut w, b"* SEARCH 7 1000 50000\r\nO1 OK found\r\n")
                .await
                .unwrap();
            if page_index == 0 {
                select(&mut w).await;
            }
        }
    });
    let mut p = params(port);
    p["limit"] = json!(2);
    let first = super::super::call("imap.list", &p).await.unwrap();
    assert_eq!(first["page"]["ids"], json!(["1.7:INBOX", "1.1000:INBOX"]));
    assert!(first["continuation"].is_null());
    p["pageToken"] = first["page"]["nextPageToken"].clone();
    let second = super::super::call("imap.list", &p).await.unwrap();
    assert_eq!(second["page"]["ids"], json!(["1.50000:INBOX"]));
    assert_eq!(second["page"]["nextPageToken"], "");
    peer.await.unwrap();
}
#[test]
fn unsolicited_flags_preserve_snapshot_dates() {
    let dates = fetched_dates(b"* 1 FETCH (UID 7 INTERNALDATE \"23-Sep-2026 12:00:00 +0000\")\r\n* 2 FETCH (UID 8 FLAGS ())\r\n* 2 FETCH (UID 8 INTERNALDATE \"22-Sep-2026 12:00:00 +0000\")\r\n* 1 FETCH (UID 7 FLAGS (\\Seen))\r\n").unwrap();
    assert_eq!(
        page(&[7, 8], &dates, "INBOX", 1, 0, 1, false)["ids"],
        json!(["1.7:INBOX"])
    );
}

#[tokio::test]
async fn date_scan_fits_a_server_capping_each_argument_at_4096_bytes() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let peer = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut w: Wire = BufReader::new(Box::new(stream));
        greeting(&mut w).await;
        // A sparse four-digit inbox: as a comma list its UIDs need ~9 KB.
        let inbox: Vec<u32> = (4..=2300).filter(|uid| uid % 7 != 0).collect();
        while let Ok(raw) = line(&mut w).await {
            let request = String::from_utf8(raw).unwrap();
            let request = request.trim_end();
            // Stalwart refuses any single argument longer than 4096 bytes.
            if request.split(' ').any(|arg| arg.len() > 4096) {
                write(
                    &mut w,
                    b"O1 BAD [PARSE] Argument exceeds maximum length of 4096 bytes.\r\n",
                )
                .await
                .unwrap();
                continue;
            }
            let mut response = String::new();
            if request == "O1 SELECT \"INBOX\"" {
                response.push_str("* OK [UIDVALIDITY 1] valid\r\nO1 OK selected\r\n");
            } else if let Some(fetch) = request.strip_prefix("O1 UID FETCH ") {
                let (set, fields) = fetch.split_once(' ').unwrap();
                let wanted = |uid: u32| {
                    set.split(',').any(|part| match part.split_once(':') {
                        Some((first, "*")) => uid >= first.parse().unwrap(),
                        Some((first, last)) => {
                            (first.parse().unwrap()..=last.parse().unwrap()).contains(&uid)
                        }
                        None => uid == part.parse::<u32>().unwrap(),
                    })
                };
                let dated = fields.contains("INTERNALDATE");
                for uid in inbox.iter().copied().filter(|uid| wanted(*uid)) {
                    response.push_str(&if dated {
                        format!("* {uid} FETCH (UID {uid} INTERNALDATE \"21-Sep-2026 12:00:00 +0000\")\r\n")
                    } else {
                        format!("* {uid} FETCH (UID {uid})\r\n")
                    });
                }
                response.push_str("O1 OK fetched\r\n");
            } else {
                panic!("unexpected command: {request}");
            }
            write(&mut w, response.as_bytes()).await.unwrap();
        }
    });
    let mut p = params(port);
    p["query"] = json!("folder:INBOX");
    let page = super::super::call("imap.list", &p).await.unwrap();
    assert_eq!(
        page["page"]["ids"],
        json!(["1.2300:INBOX", "1.2299:INBOX", "1.2298:INBOX"])
    );
    peer.abort();
}

#[tokio::test]
async fn multi_window_dates_settle_before_paging_and_ignore_unsolicited_flags() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let peer = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut w: Wire = BufReader::new(Box::new(stream));
        greeting(&mut w).await;
        let mut searches = 0;
        let mut batches = Vec::new();
        loop {
            let request = String::from_utf8(line(&mut w).await.unwrap()).unwrap();
            let mut response = String::new();
            if request == "O1 SELECT \"INBOX\"\r\n" {
                response.push_str("* OK [UIDVALIDITY 1] valid\r\nO1 OK selected\r\n");
            } else if let Some(fetch) = request.strip_prefix("O1 UID FETCH ") {
                let (set, fields) = fetch.split_once(' ').unwrap();
                let ids: Vec<u32> = if set == "1:*" {
                    (1..=4100).collect()
                } else {
                    let (first, last) = set.split_once(':').unwrap_or((set, set));
                    (first.parse().unwrap()..=last.parse().unwrap()).collect()
                };
                let dated = fields.contains("INTERNALDATE");
                if dated {
                    assert!(ids.len() <= 4096, "date response must be bounded");
                    batches.push(ids.len());
                }
                for uid in ids {
                    // Date order deliberately crosses the 4096-message boundary.
                    let day = match uid {
                        1 => 24,
                        4097 => 23,
                        2 => 22,
                        _ => 21,
                    };
                    response.push_str(&if dated {
                        format!("* {uid} FETCH (UID {uid} INTERNALDATE \"{day}-Sep-2026 12:00:00 +0000\")\r\n")
                    } else {
                        format!("* {uid} FETCH (UID {uid})\r\n")
                    });
                }
                // Both within and outside the current batch: neither may erase
                // UID 1's date or add a post-snapshot arrival to the page.
                if dated {
                    response.push_str(
                        "* 1 FETCH (UID 1 FLAGS (\\Seen))\r\n* 4101 FETCH (UID 4101 FLAGS ())\r\n",
                    );
                }
                response.push_str("O1 OK fetched\r\n");
            } else if let Some(search) = request.strip_prefix("O1 UID SEARCH UID ") {
                let (range, _) = search.split_once(' ').unwrap();
                let (first, last) = range.split_once(':').unwrap();
                let first: u32 = first.parse().unwrap();
                let last: u32 = last.parse().unwrap();
                response.push_str("* SEARCH");
                for uid in first..=last.min(4100) {
                    response.push_str(&format!(" {uid}"));
                }
                response.push_str("\r\nO1 OK searched\r\n");
                searches += 1;
            } else {
                panic!("unexpected command: {request}");
            }
            write(&mut w, response.as_bytes()).await.unwrap();
            if searches == 4 {
                break;
            }
        }
        assert_eq!(batches, [4096, 4, 4096, 4]);
    });
    let mut p = params(port);
    p["limit"] = json!(2);
    // Also usable as a runtime regression on the old UID-only implementation:
    // it understands the same snapshot/search commands but chooses the wrong page.
    p["progressive"] = json!(false);
    let first = super::super::call("imap.list", &p).await.unwrap();
    assert_eq!(first["page"]["ids"], json!(["1.1:INBOX", "1.4097:INBOX"]));
    assert!(first["continuation"].is_null());
    p["pageToken"] = first["page"]["nextPageToken"].clone();
    let second = super::super::call("imap.list", &p).await.unwrap();
    assert_eq!(second["page"]["ids"], json!(["1.2:INBOX", "1.4100:INBOX"]));
    peer.await.unwrap();
}

#[tokio::test]
async fn native_metadata_fetch_and_mime_parse_stay_in_backend() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let peer = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut w: Wire = BufReader::new(Box::new(stream));
        greeting(&mut w).await;
        select(&mut w).await;
        assert_eq!(line(&mut w).await.unwrap(),b"O1 UID FETCH 7,8 (UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID REPLY-TO LIST-UNSUBSCRIBE)])\r\n");
        for uid in [8, 7] {
            let raw = format!("From: Test <test@example.org>\r\nSubject: Message {uid}\r\n\r\n");
            write(&mut w,format!("* {uid} FETCH (UID {uid} FLAGS (\\Flagged) RFC822.SIZE 88 BODY[HEADER.FIELDS (FROM SUBJECT)] {{{}}}\r\n{raw})\r\n",raw.len()).as_bytes()).await.unwrap();
        }
        write(&mut w, b"O1 OK fetched\r\n").await.unwrap();
    });
    let mut p = params(port);
    p["ids"] = json!(["1.7:INBOX", "1.8:INBOX"]);
    let result = super::super::call("imap.messages", &p).await.unwrap();
    assert_eq!(result["messages"][0]["id"], "1.7:INBOX");
    assert_eq!(result["messages"][1]["id"], "1.8:INBOX");
    assert_eq!(
        result["messages"][0]["labelIds"],
        json!(["UNREAD", "STARRED", "INBOX"])
    );
    assert_eq!(
        result["messages"][0]["payload"]["headers"][1]["value"],
        "Message 7"
    );
    peer.await.unwrap();
}
#[tokio::test]
async fn original_query_controls_are_rejected_before_connecting() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    for suffix in ["\r", "\n", "\r\n", "\0", "\t", "\x7f"] {
        for query in ["folder:INBOX UNSEEN", "search:TEXT \"1Password\""] {
            let mut p = params(port);
            p["query"] = json!(format!("{query}{suffix}"));
            assert_eq!(
                super::super::call("imap.list", &p).await,
                Err("invalid_params")
            );
        }
    }
    assert!(
        tokio::time::timeout(Duration::from_millis(20), listener.accept())
            .await
            .is_err()
    );
}
/// A 10 000-message INBOX on a server that answers every command in three
/// seconds: nine replies, twenty-seven seconds, and nothing wrong with either
/// side. The call budget has to clear that, because what it exists to stop is a
/// call that never ends rather than one that is merely slow. Real seconds, on
/// purpose: the budget this replaces is a wall-clock 22 s, and there is no way
/// to spend more than that without spending it.
#[tokio::test]
async fn a_slow_server_that_answers_every_command_still_pages() {
    const SLOW: Duration = Duration::from_secs(3);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let peer = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut w: Wire = BufReader::new(Box::new(stream));
        write(&mut w, b"* OK ready\r\n").await.unwrap();
        let mut replies = 0u32;
        loop {
            let request = String::from_utf8(line(&mut w).await.unwrap()).unwrap();
            replies += 1;
            // Well inside one command's budget, and well outside the call's
            // old one once the conversation has run its length.
            tokio::time::sleep(SLOW).await;
            let mut response = String::new();
            let last = if request.starts_with("O1 LOGIN") {
                response.push_str("O1 OK login\r\n");
                false
            } else if request.starts_with("O1 CAPABILITY") {
                response.push_str("* CAPABILITY IMAP4rev1\r\nO1 OK caps\r\n");
                false
            } else if request.starts_with("O1 LIST") {
                response.push_str("* LIST () \"/\" INBOX\r\nO1 OK folders\r\n");
                false
            } else if request == "O1 SELECT \"INBOX\"\r\n" {
                response.push_str("* OK [UIDVALIDITY 1] valid\r\nO1 OK selected\r\n");
                false
            } else if let Some(fetch) = request.strip_prefix("O1 UID FETCH ") {
                let (set, fields) = fetch.trim_end().split_once(' ').unwrap();
                let dated = fields.contains("INTERNALDATE");
                let ids: Vec<u32> = if set == "1:*" {
                    (1..=9000).collect()
                } else {
                    let (first, last) = set.split_once(':').unwrap_or((set, set));
                    (first.parse().unwrap()..=last.parse().unwrap()).collect()
                };
                for uid in &ids {
                    response.push_str(&if dated {
                        format!("* {uid} FETCH (UID {uid} INTERNALDATE \"21-Sep-2026 12:00:00 +0000\")\r\n")
                    } else {
                        format!("* {uid} FETCH (UID {uid})\r\n")
                    });
                }
                response.push_str("O1 OK fetched\r\n");
                // The snapshot, then one date window per 4 096 UIDs.
                dated && ids.last() == Some(&9000)
            } else {
                panic!("unexpected command: {request}");
            };
            write(&mut w, response.as_bytes()).await.unwrap();
            if last {
                break;
            }
        }
        replies
    });
    let mut p = params(port);
    p["query"] = json!("folder:INBOX");
    p["limit"] = json!(3);
    let listed = super::super::call("imap.list", &p).await.unwrap();
    assert_eq!(
        listed["page"]["ids"],
        json!(["1.9000:INBOX", "1.8999:INBOX", "1.8998:INBOX"])
    );
    let replies = peer.await.unwrap();
    assert!(replies >= 9, "the conversation has to be the long one");
    assert!(
        SLOW * replies > Duration::from_secs(22),
        "the test only means something while the conversation outlasts the budget it replaced"
    );
}
/// The other half of the same budget: a server that takes a command and then
/// says nothing is a hang, and it has to end the call long before the whole
/// conversation's allowance would. Thirty real seconds, for the reason above.
#[tokio::test]
async fn a_command_that_is_never_answered_ends_the_call() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let peer = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut w: Wire = BufReader::new(Box::new(stream));
        write(&mut w, b"* OK ready\r\n").await.unwrap();
        assert!(line(&mut w).await.unwrap().starts_with(b"O1 LOGIN"));
        tokio::time::sleep(Duration::from_secs(3600)).await;
    });
    assert_eq!(
        super::super::call("imap.list", &params(port)).await,
        Err("request_timed_out")
    );
    peer.abort();
}
#[test]
fn non_ascii_search_declares_utf8_charset() {
    assert_eq!(
        uid_search("UID 1:9 TEXT \"invoice\""),
        "UID SEARCH UID 1:9 TEXT \"invoice\""
    );
    assert_eq!(
        uid_search("UID 1:9 TEXT \"ατομικής\""),
        "UID SEARCH CHARSET UTF-8 UID 1:9 TEXT \"ατομικής\""
    );
}

#[test]
fn a_full_read_carries_a_message_larger_than_the_generic_parse_limit() {
    // ~17 MiB of attachment, base64-encoded to ~23 MiB: over MAX_MESSAGE, under LIMIT.
    let attachment = "QUFB".repeat(17 * 1024 * 1024 / 3);
    let raw = format!(
        "Subject: big\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nhello\r\n--b\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=big.bin\r\nContent-Transfer-Encoding: base64\r\n\r\n{attachment}\r\n--b--\r\n"
    );
    assert!(raw.len() > crate::message::MAX_MESSAGE && raw.len() < LIMIT);
    let data = [
        format!(
            "* 1 FETCH (UID 7 RFC822.SIZE {} BODY[] {{{}}}\r\n",
            raw.len(),
            raw.len()
        )
        .as_bytes(),
        raw.as_bytes(),
        b")\r\nO1 OK done\r\n",
    ]
    .concat();
    let boxes = parse_folders(b"* LIST (\\Inbox) \"/\" INBOX\r\n").unwrap();
    let parsed = parse_messages(&data, "INBOX", 1, true, &boxes).unwrap();
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0]["id"], "1.7:INBOX");
}
#[test]
fn list_decodes_modified_utf7_surrogate_pairs() {
    let boxes = parse_folders(b"* LIST () \"/\" \"&XeVPXA-/&W6JiNw- &2D3eAA-\"\r\n").unwrap();
    let value = folders_value(&boxes);
    let label = value["labels"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["id"] == "&XeVPXA-/&W6JiNw- &2D3eAA-")
        .expect("the folder is listed");
    assert_eq!(label["name"], "工作/客户 😀");
}
#[test]
fn a_page_where_every_fetch_failed_reports_the_failure() {
    assert_eq!(
        complete_or_failed(&[], Some("mail_auth_failed")),
        Err("mail_auth_failed")
    );
    assert!(complete_or_failed(&[json!({"id":"1"})], Some("mail_network_failed")).is_ok());
    assert!(complete_or_failed(&[], None).is_ok());
}

#[test]
fn status_text_is_free_text_not_structure() {
    let data = b"* OK [UIDVALIDITY 7] Hi :) don't \"quote ( {5}\r\n\
* NO Quota ) exceeded \"\r\n\
* BAD bad { token\r\n\
* PREAUTH ready (( here\r\n\
* BYE logging out )\r\n\
+ go ahead (\r\n\
* SEARCH 4 9\r\n\
* 1 FETCH (UID 9 BODY[] {3}\r\nab))\r\n\
A1 OK [READ-WRITE] done ) \"{\r\n";
    let rows = nodes(data).unwrap();
    assert_eq!(rows.len(), 9);
    assert_eq!(rows[0][2].text(), b"[UIDVALIDITY 7]");
    assert_eq!(rows[0][3].text(), b"Hi :) don't \"quote ( {5}");
    assert_eq!(rows[1][2].text(), b"Quota ) exceeded \"");
    assert_eq!(rows[8][1].text(), b"OK");
    assert_eq!(rows[8][3].text(), b"done ) \"{");
    assert_eq!(search_uids(data).unwrap(), vec![4, 9]);
    assert_eq!(rows[7][3].list()[3].text(), b"ab)");
    assert_eq!(nodes(b"A1 OK done (").unwrap()[0][2].text(), b"done (");
    let code = nodes(b"* OK [X [a]] t\r\n* NO [oops ( text\r\n* OK\r\n").unwrap();
    assert_eq!(code[0][2].text(), b"[X [a]]");
    assert_eq!(code[0][3].text(), b"t");
    assert_eq!(code[1][2].text(), b"[oops ( text");
    assert_eq!(code[2].len(), 2);
    // Structure outside status text is still validated.
    assert!(nodes(b"* LIST (\\HasNoChildren \"/\" INBOX\r\n").is_err());
    assert!(nodes(b"* SEARCH 1 )\r\n").is_err());
}
#[test]
fn archive_fallback_matches_namespaced_folders() {
    // #625: Dovecot-style namespace with no \Archive attribute.
    let boxes = parse_folders(
        b"* LIST () \".\" INBOX\r\n* LIST () \".\" INBOX.Archive\r\n* LIST () \".\" INBOX.Sent\r\n",
    )
    .unwrap();
    assert_eq!(resolve(&boxes, "\\Archive").unwrap(), "INBOX.Archive");
    assert_eq!(resolve(&boxes, "\\Sent").unwrap(), "INBOX.Sent");
    let boxes =
        parse_folders(b"* LIST () \"/\" INBOX\r\n* LIST () \"/\" INBOX/Archives\r\n").unwrap();
    assert_eq!(resolve(&boxes, "\\Archive").unwrap(), "INBOX/Archives");
    // A segment that merely ends in the name does not match without a delimiter.
    let boxes = parse_folders(b"* LIST () \".\" INBOX\r\n* LIST () \".\" OldArchive\r\n").unwrap();
    assert!(resolve(&boxes, "\\Archive").is_err());
}
#[test]
fn archive_attribute_wins_over_name_fallback() {
    let boxes =
        parse_folders(b"* LIST () \".\" INBOX\r\n* LIST (\\Archive) \".\" Stored\r\n").unwrap();
    assert_eq!(resolve(&boxes, "\\Archive").unwrap(), "Stored");
    let boxes = parse_folders(b"* LIST () \".\" INBOX.Archive\r\n* LIST (\\Archive) \".\" Stored\r\n* LIST () \".\" Archive\r\n").unwrap();
    assert_eq!(resolve(&boxes, "\\Archive").unwrap(), "Stored");
    // Without an attribute a top-level name beats a namespaced one.
    let boxes =
        parse_folders(b"* LIST () \".\" INBOX.Archive\r\n* LIST () \".\" Archive\r\n").unwrap();
    assert_eq!(resolve(&boxes, "\\Archive").unwrap(), "Archive");
}

#[tokio::test]
async fn folder_page_and_continuation_expire_before_reusing_an_old_snapshot() {
    // One port for all three servers: the system may hand a closed port to the
    // next test, and each server must still start without cached folders.
    let listener = Arc::new(tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap());
    let port = listener.local_addr().unwrap().port();
    for (page, continuation) in [("17.1", false), ("1", false), ("", true)] {
        let mut p = params(port);
        let listener = listener.clone();
        let peer = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut w: Wire = BufReader::new(Box::new(socket));
            greeting(&mut w).await;
            assert_eq!(line(&mut w).await.unwrap(), b"O1 SELECT \"INBOX\"\r\n");
            write(
                &mut w,
                b"* OK [UIDVALIDITY 29] current\r\nO1 OK selected\r\n",
            )
            .await
            .unwrap();
            assert_eq!(w.read(&mut [0]).await.unwrap(), 0);
        });
        p["pageToken"] = json!(page);
        if continuation {
            let state = json!({"folder":"INBOX","criteria":"UNSEEN","requestToken":p["requestToken"],"found":[42],"ceiling":42});
            p["continuation"] = json!(URL_SAFE_NO_PAD.encode(state.to_string()));
        }
        assert_eq!(
            super::super::call("imap.listContinue", &p).await,
            Err("imap_search_expired")
        );
        peer.await.unwrap();
    }
}
