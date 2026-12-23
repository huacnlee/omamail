use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

#[test]
fn encoded_headers_stay_encoded_until_the_shared_reader_decodes_them() {
    let raw = b"Subject: =?utf-8?B?5L2g5aW9?=\r\n\tworld\r\n\r\nbody";
    let payload = super::parse(raw).unwrap();
    assert_eq!(payload["headers"][0]["value"], "=?utf-8?B?5L2g5aW9?= world");
}

#[test]
fn malformed_multipart_remains_readable() {
    for (body, mime) in [
        ("the body anyway", "text/plain"),
        ("<html><body>hello</body></html>", "text/html"),
    ] {
        let raw = format!("Content-Type: multipart/alternative; boundary=NOPE\r\n\r\n{body}");
        let payload = super::parse(raw.as_bytes()).unwrap();
        assert_eq!(payload["mimeType"], mime);
        assert_eq!(payload["body"]["data"], URL_SAFE_NO_PAD.encode(body));
    }
}

#[test]
fn mime_normalizes_binary_attachments_without_text_conversion() {
    let raw=b"Subject: hello\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\ncaf=E9\r\n--x\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=blob.bin\r\nContent-Transfer-Encoding: base64\r\n\r\nAP+A\r\n--x--\r\n";
    let parsed = super::parse(raw).unwrap();
    assert_eq!(
        parsed["parts"][0]["body"]["data"],
        URL_SAFE_NO_PAD.encode(b"caf\xe9")
    );
    assert_eq!(
        parsed["parts"][1]["body"]["data"],
        URL_SAFE_NO_PAD.encode([0, 255, 128])
    );
    assert_eq!(parsed["parts"][1]["body"]["attachmentId"], "part:2");
    assert_eq!(parsed["parts"][1]["filename"], "blob.bin");
}

#[test]
fn input_limits_are_enforced() {
    assert_eq!(
        super::parse(&vec![0; super::MAX_MESSAGE + 1]),
        Err("message_too_large")
    );
}

#[test]
fn inline_images_are_embedded_instead_of_listed_as_attachments() {
    fn part(mime: &str, filename: &str, headers: serde_json::Value) -> serde_json::Value {
        serde_json::json!({
            "mimeType": mime,
            "filename": filename,
            "headers": headers,
            "body": {"attachmentId": format!("part:{filename}"), "size": 64, "data": ""}
        })
    }
    let message = serde_json::json!({"payload": {
        "mimeType": "multipart/related",
        "headers": [],
        "parts": [
            {"mimeType": "text/html", "body": {"data": URL_SAFE_NO_PAD.encode(
                r#"<img src="cid:logo@example.invalid"><img src="CID:Pixel@example.invalid">
                   <img src='cid:attachment-logo%40example.invalid'>"#
            )}},
            part("image/png", "logo.png", serde_json::json!([
                {"name":"Content-Disposition", "value":"inline"},
                {"name":"Content-ID", "value":"<logo@example.invalid>"}
            ])),
            part("image/gif", "pixel.gif", serde_json::json!([
                {"name":"Content-ID", "value":"<pixel@example.invalid>"}
            ])),
            part("image/png", "attachment-logo.png", serde_json::json!([
                {"name":"Content-Disposition", "value":"inline; filename=attachment-logo.png"},
                {"name":"Content-ID", "value":"<attachment-logo@example.invalid>"}
            ])),
            part("image/jpeg", "photo.jpg", serde_json::json!([
                {"name":"Content-Disposition", "value":"attachment; filename=photo.jpg"},
                {"name":"Content-ID", "value":"<photo@example.invalid>"}
            ])),
            part("application/pdf", "document.pdf", serde_json::json!([
                {"name":"Content-Disposition", "value":"inline"}
            ]))
        ]
    }});

    let prepared = super::content::prepare(&message, 0).unwrap();
    let listed: Vec<_> = prepared["attachments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|attachment| attachment["filename"].as_str().unwrap())
        .collect();
    assert_eq!(listed, ["photo.jpg", "document.pdf"]);
}

// A picture shared from a phone arrives `inline` beside a plain-text body,
// with no HTML to show it. Left out of the attachments it could not be seen or
// saved at all, and the message read as empty. The same holds for an embedded
// image whose Content-ID the HTML does not name.
#[test]
fn inline_images_the_html_does_not_show_are_listed_as_attachments() {
    fn image(filename: &str, headers: serde_json::Value) -> serde_json::Value {
        serde_json::json!({
            "mimeType": "image/png",
            "filename": filename,
            "headers": headers,
            "body": {"attachmentId": format!("part:{filename}"), "size": 253526}
        })
    }
    fn listed(message: &serde_json::Value) -> Vec<String> {
        super::content::prepare(message, 0).unwrap()["attachments"]
            .as_array()
            .unwrap()
            .iter()
            .map(|attachment| attachment["filename"].as_str().unwrap().to_owned())
            .collect()
    }

    // As iOS Mail sends a shared screenshot, read by the parser IMAP mail uses.
    let shared = b"Subject: Screenshot\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n\
        --x\r\nContent-Type: text/plain; charset=us-ascii\r\n\r\n\r\n\r\n\
        --x\r\nContent-Type: image/png; name=\"Screenshot.png\"\r\n\
        Content-Disposition: inline; filename=\"Screenshot.png\"\r\n\
        Content-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n\
        --x\r\nContent-Type: text/plain; charset=us-ascii\r\n\r\n\r\nSent from my iPhone\r\n\
        --x--\r\n";
    let shared = serde_json::json!({"payload": super::parse(shared).unwrap()});
    assert_eq!(listed(&shared), ["Screenshot.png"]);

    let html = serde_json::json!({"payload": {
        "mimeType": "multipart/related",
        "parts": [
            {"mimeType": "text/html", "body": {"data": URL_SAFE_NO_PAD.encode(
                r#"<p>Hello</p><img src="cid:shown@example.invalid">"#
            )}},
            image("shown.png", serde_json::json!([
                {"name":"Content-Disposition", "value":"inline"},
                {"name":"Content-ID", "value":"<shown@example.invalid>"}
            ])),
            image("unnamed.png", serde_json::json!([
                {"name":"Content-Disposition", "value":"inline"},
                {"name":"Content-ID", "value":"<unnamed@example.invalid>"}
            ])),
            image("no-id.png", serde_json::json!([
                {"name":"Content-Disposition", "value":"inline"}
            ]))
        ]
    }});
    assert_eq!(listed(&html), ["unnamed.png", "no-id.png"]);
}

// Some senders put the markup itself in the text/plain alternative. Shown as
// text that is a page of tags, so the HTML part is read instead; text that
// merely opens with an angle bracket stays the sender's text.
#[test]
fn markup_in_the_plain_alternative_is_read_from_the_html_part() {
    fn message(plain: &str, html: Option<&str>) -> serde_json::Value {
        let mut parts = vec![serde_json::json!({"mimeType":"text/plain",
            "body":{"data":URL_SAFE_NO_PAD.encode(plain)}})];
        if let Some(html) = html {
            parts.push(serde_json::json!({"mimeType":"text/html",
                "body":{"data":URL_SAFE_NO_PAD.encode(html)}}));
        }
        serde_json::json!({"payload":{"mimeType":"multipart/alternative","parts":parts}})
    }
    let html = "<!doctype html><html><body><p>Send money easily</p></body></html>";
    for markup in [
        "\n\n<!--[if gte mso 9]><style>.a { display: block; }</style><![endif]-->\n<div><p>Send money easily</p></div>\n",
        "<html><body><p>Send money easily</p></body></html>",
        "<DIV class=\"x\"><P>Send money easily</P></DIV>",
        "<head><style>p { color: red; }</style></head><body><p>Send money easily</p></body>",
        "<body><p>Send money easily</p></body>",
        "<style>p { color: red; }</style><div><p>Send money easily</p></div>",
    ] {
        let body = &super::content::prepare(&message(markup, Some(html)), 0).unwrap()["body"];
        assert_eq!(body["source"], "html", "{markup}");
        assert_eq!(body["text"], "Send money easily", "{markup}");
    }
    for text in [
        "<paul@example.com> wrote:\n> see </p> in the docs",
        "<div> is a block element, <span> is not.\nRegards",
        "Send money easily",
        "<div> is a block element; close it with </div>",
        "<p>See the docs for </p>",
        "<html> is the root element; close it with </html>",
        "<head> contains metadata; close it with </head>",
        "<body> contains visible content; close it with </body>",
        "<style> declares CSS </style><body> contains content </body>",
        "<!-- example --> <div> is closed with </div>",
        "<div><span>code</span></div> is an example ending with </p>",
    ] {
        let body = &super::content::prepare(&message(text, Some(html)), 0).unwrap()["body"];
        assert_eq!(body["source"], "plain", "{text}");
        assert_eq!(body["text"], text, "{text}");
    }
    // With no HTML part there is nothing better to read.
    let only = "<div><p>Send money easily</p></div>";
    let body = &super::content::prepare(&message(only, None), 0).unwrap()["body"];
    assert_eq!(body["source"], "plain");
    assert_eq!(body["text"], only);
}

// Outgoing mail in Chinese, built and read back: an encoded subject and display
// names (RFC 2047), UTF-8 text and HTML parts, and a Chinese attachment name.
// The attachment name goes out as an RFC 2047 word in the parameter, as the
// Qt backend's builder writes it, and is checked here as readers decode it.
#[test]
fn chinese_outgoing_mail_reads_back_as_written() {
    use base64::engine::general_purpose::STANDARD;
    let body = "你好，世界\n第二行：Hello 世界 😀";
    let fields = serde_json::json!({
        "from": "jane@example.com",
        "fromName": "简 · 张三",
        "to": "王小明 <wang@example.cn>, \"李雷，测试\" <lilei@example.cn>",
        "subject": "季度回顾：预算与人员安排 😀",
        "body": body,
        "signatureHtml": "<b>签名</b>",
        "boundary": "b",
        "date": "Sat, 12 Sep 2026 10:00:00 +0000",
        "messageId": "<cjk@example.com>",
        "attachments": [{
            "filename": "季度报告（终稿）.pdf",
            "mimeType": "application/pdf",
            "data": STANDARD.encode(b"%PDF synthetic"),
        }],
    });
    let built = super::compose::build(&fields).unwrap();
    let raw = URL_SAFE_NO_PAD
        .decode(built["raw"].as_str().unwrap())
        .unwrap();
    // Headers are 7-bit on the wire.
    let head = &raw[..raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap()];
    assert!(head.is_ascii(), "{}", String::from_utf8_lossy(head));

    let mail = mailparse::parse_mail(&raw).unwrap();
    let get = |name: &str| mail.headers.iter().find(|h| h.get_key() == name).unwrap();
    assert_eq!(get("Subject").get_value(), "季度回顾：预算与人员安排 😀");
    let people = |name: &str| -> Vec<(String, String)> {
        mailparse::addrparse_header(get(name))
            .unwrap()
            .iter()
            .map(|a| match a {
                mailparse::MailAddr::Single(s) => {
                    (s.display_name.clone().unwrap_or_default(), s.addr.clone())
                }
                mailparse::MailAddr::Group(_) => panic!("group in {name}"),
            })
            .collect()
    };
    assert_eq!(
        people("From"),
        [("简 · 张三".to_owned(), "jane@example.com".to_owned())]
    );
    assert_eq!(
        people("To"),
        [
            ("王小明".to_owned(), "wang@example.cn".to_owned()),
            ("李雷，测试".to_owned(), "lilei@example.cn".to_owned()),
        ]
    );

    // multipart/mixed: [alternative(text, html), attachment]
    assert_eq!(mail.subparts.len(), 2);
    let alt = &mail.subparts[0];
    assert_eq!(alt.subparts.len(), 2);
    assert_eq!(alt.subparts[0].ctype.mimetype, "text/plain");
    assert_eq!(alt.subparts[0].ctype.charset.to_ascii_lowercase(), "utf-8");
    assert_eq!(alt.subparts[0].get_body().unwrap(), body);
    assert_eq!(alt.subparts[1].ctype.mimetype, "text/html");
    let html = alt.subparts[1].get_body().unwrap();
    assert!(html.contains("你好，世界"), "{html}");
    assert!(html.contains("Hello 世界 😀"), "{html}");
    assert!(html.contains("<b>签名</b>"), "{html}");

    let file = &mail.subparts[1];
    assert_eq!(file.get_body_raw().unwrap(), b"%PDF synthetic");
    // The app's reader (parse, then prepare) names it as written.
    let message = serde_json::json!({"id": "m", "payload": super::parse(&raw).unwrap()});
    let shown = super::content::prepare(&message, 0).unwrap();
    assert_eq!(shown["attachments"][0]["filename"], "季度报告（终稿）.pdf");
    assert_eq!(shown["body"]["text"], body);
}

// A Chinese attachment name sent the RFC 2231 way (`filename*=`) by another
// client reads back too.
#[test]
fn rfc2231_chinese_attachment_name_is_read() {
    let raw = "Content-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nhi\r\n--x\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename*=UTF-8''%E5%AD%A3%E5%BA%A6%E6%8A%A5%E5%91%8A.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\nAA==\r\n--x--\r\n";
    let message = serde_json::json!({"id": "m", "payload": super::parse(raw.as_bytes()).unwrap()});
    let shown = super::content::prepare(&message, 0).unwrap();
    assert_eq!(shown["attachments"][0]["filename"], "季度报告.pdf");
}

#[test]
fn raw_utf8_headers_are_decoded_as_utf8() {
    // RFC 6532 / SMTPUTF8 example from #591.
    let raw = "From: José <jose@example.com>\r\nSubject: Reunião — café\r\n\tfolded\r\n\r\nHello";
    let payload = super::parse(raw.as_bytes()).unwrap();
    assert_eq!(payload["headers"][0]["value"], "José <jose@example.com>");
    assert_eq!(payload["headers"][1]["value"], "Reunião — café folded");
}

#[test]
fn non_utf8_header_bytes_fall_back_to_latin1() {
    let raw = b"Subject: caf\xe9\r\n\r\nHello";
    let payload = super::parse(raw).unwrap();
    assert_eq!(payload["headers"][0]["value"], "café");
}

#[test]
fn non_ascii_attachment_filenames_use_valid_mime_parameters() {
    use serde_json::json;
    for (filename, expected) in [("relatório.pdf", "relatório.pdf"), ("   ", "attachment")] {
        let fields = json!({"body":"x","boundary":"b","attachments":[
            {"filename":filename,"mimeType":"application/pdf","data":"AA"}]});
        let output = super::compose::build(&fields).unwrap();
        let raw = URL_SAFE_NO_PAD
            .decode(output["raw"].as_str().unwrap())
            .unwrap();
        let wire = String::from_utf8(raw.clone()).unwrap();
        assert!(!wire.contains("name=="), "{wire}");
        assert!(!wire.contains("name=\r\n"), "{wire}");
        assert!(!wire.contains("name=;"), "{wire}");
        let parsed = super::parse(&raw).unwrap();
        assert_eq!(parsed["parts"][1]["filename"], expected, "{wire}");
        let mail = mailparse::parse_mail(&raw).unwrap();
        let disposition = mail.subparts[1].get_content_disposition();
        assert_eq!(disposition.params["filename"], expected, "{wire}");
    }
}

// A picture imported as the signature has no words of its own: the typed
// signature stays in the HTML part, with the picture under it (#583).
#[test]
fn picture_signature_keeps_the_typed_signature_beside_it() {
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let fields = serde_json::json!({
        "from": "jane@example.com",
        "to": "bob@example.com",
        "subject": "Hi",
        "body": "Hello Bob\n\nJane Doe\nACME Inc.",
        "signature": "Jane Doe\nACME Inc.",
        "signatureHtml": format!("<p><img src=\"data:image/png;base64,{png}\"></p>"),
        "boundary": "b",
        "date": "Sat, 12 Sep 2026 10:00:00 +0000",
        "messageId": "<sig@example.com>",
    });
    let built = super::compose::build(&fields).unwrap();
    let raw = URL_SAFE_NO_PAD
        .decode(built["raw"].as_str().unwrap())
        .unwrap();
    let mail = mailparse::parse_mail(&raw).unwrap();
    assert_eq!(mail.ctype.mimetype, "multipart/related");
    let alt = &mail.subparts[0];
    let html = alt.subparts[1].get_body().unwrap();
    let words = html
        .find("Jane Doe<br>ACME Inc.")
        .unwrap_or_else(|| panic!("{html}"));
    let picture = html
        .find("src=\"cid:sig1@omamail\"")
        .unwrap_or_else(|| panic!("{html}"));
    assert!(words < picture, "{html}");
    assert_eq!(
        mailparse::MailHeaderMap::get_first_value(&mail.subparts[1].headers[..], "Content-ID")
            .unwrap(),
        "<sig1@omamail>"
    );

    // Alt text, even with a `>` in it, is not words of the signature's own.
    let mut with_alt = fields.clone();
    with_alt["signatureHtml"] = serde_json::json!(format!(
        "<p><img alt=\"Logo > ACME\" src=\"data:image/png;base64,{png}\"></p>"
    ));
    let built = super::compose::build(&with_alt).unwrap();
    let raw = URL_SAFE_NO_PAD
        .decode(built["raw"].as_str().unwrap())
        .unwrap();
    let mail = mailparse::parse_mail(&raw).unwrap();
    let html = mail.subparts[0].subparts[1].get_body().unwrap();
    assert!(html.contains("Jane Doe<br>ACME Inc."), "{html}");

    // An HTML signature with words of its own still stands in for the typed one.
    let mut fields = fields;
    fields["signatureHtml"] = serde_json::json!("<b>Jane</b>");
    let built = super::compose::build(&fields).unwrap();
    let raw = URL_SAFE_NO_PAD
        .decode(built["raw"].as_str().unwrap())
        .unwrap();
    let mail = mailparse::parse_mail(&raw).unwrap();
    let html = mail.subparts[1].get_body().unwrap();
    assert!(
        html.contains("<b>Jane</b>") && !html.contains("ACME"),
        "{html}"
    );
}
/// Gmail's API hands back some KOI8-R-labelled parts already converted to
/// UTF-8 while the part header still says `koi8-r` (#385, the reporter's
/// synthetic repro). Decoding those bytes as KOI8-R again showed mojibake
/// ("п≈п╢я─п╟п╡п╣п╧я┌п╣"). Genuine KOI8-R bytes must still decode as KOI8-R.
#[test]
fn utf8_text_under_a_koi8_label_is_not_decoded_twice() {
    let text = "Здравейте, това е синтетичен тест.";
    let html = format!("<p>{text}</p>");
    for (charset, mime, body) in [("koi8-r", "text/plain", text), ("KOI8-U", "text/plain", text), ("koi8-r", "text/html", html.as_str())] {
        let koi8 = encoding_rs::KOI8_R.encode(body).0.into_owned();
        for (bytes, kind) in [(koi8, "KOI8"), (body.as_bytes().to_vec(), "UTF-8")] {
            let message = serde_json::json!({"id":"synthetic","payload":{"mimeType":mime,"filename":"",
                "headers":[{"name":"Content-Type","value":format!("{mime}; charset=\"{charset}\"")}],
                "body":{"size":bytes.len(),"data":URL_SAFE_NO_PAD.encode(&bytes)}}});
            let shown = &super::content::prepare(&message, 0).unwrap()["body"]["text"];
            assert_eq!(shown, text, "{kind} bytes labelled {charset} in {mime}");
        }
    }
}
