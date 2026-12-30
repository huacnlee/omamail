use super::*;
#[test]
fn smoke() {
    let out = sanitize("<p>Hello <b>world</b></p>", &json!({"withReader":true})).unwrap();
    assert_eq!(out["html"], "<p>Hello <b>world</b></p>");
    assert_eq!(out["reader"]["html"], "<p>Hello <strong>world</strong></p>");
}

#[test]
fn actual_javascript_sanitizer_and_reader_corpus_matches() {
    let output = std::process::Command::new("node")
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/message/html/golden.js"
        ))
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cases: Vec<Value> = serde_json::from_slice(&output.stdout).unwrap();
    assert!(cases.len() > 200);
    let mut differences = vec![];
    for (index, case) in cases.into_iter().enumerate() {
        // The oracle drops a block's centring; the sanitizer keeps it now, so
        // Original can centre it as a browser does.
        let mut options = case["options"].clone();
        if options.is_object() {
            options["dropCentring"] = json!(true);
        } else {
            options = json!({"dropCentring": true});
        }
        let actual = sanitize(case["source"].as_str().unwrap_or(""), &options).unwrap();
        for key in [
            "html",
            "blockedImages",
            "images",
            "remoteImages",
            "remoteImageSources",
            "complexity",
            "tooHeavy",
            "plainText",
        ] {
            if actual[key] != case["expected"][key] {
                differences.push(format!(
                    "case {index} {key}: actual={} expected={} source={}",
                    actual[key]
                        .to_string()
                        .chars()
                        .take(500)
                        .collect::<String>(),
                    case["expected"][key]
                        .to_string()
                        .chars()
                        .take(500)
                        .collect::<String>(),
                    case["source"]
                        .as_str()
                        .unwrap_or("")
                        .chars()
                        .take(200)
                        .collect::<String>()
                ));
            }
        }
        if case["expected"]["reader"].is_object() {
            for key in [
                "html",
                "images",
                "blockedImages",
                "complexity",
                "tooHeavy",
                "empty",
            ] {
                if actual["reader"][key] != case["expected"]["reader"][key] {
                    differences.push(format!(
                        "case {index} reader {key}: actual={} expected={} source={}",
                        actual["reader"][key]
                            .to_string()
                            .chars()
                            .take(500)
                            .collect::<String>(),
                        case["expected"]["reader"][key]
                            .to_string()
                            .chars()
                            .take(500)
                            .collect::<String>(),
                        case["source"]
                            .as_str()
                            .unwrap_or("")
                            .chars()
                            .take(200)
                            .collect::<String>()
                    ));
                }
            }
        }
    }
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}

#[test]
fn malicious_resources_remain_inert_with_images_and_sender_colors_enabled() {
    let source = r#"<body background='https://tracker.example/a'><div style='background-image:&#117;rl(https://tracker.example/b);color:red'><img src='https://tracker.example/c'><input src='file:///tmp/secret'><span style='background:u\72l(https://tracker.example/d)'>safe</span></div></body>"#;
    for allow in [false, true] {
        let result = sanitize(
            source,
            &json!({"allowRemoteImages":allow,"keepColors":true,"withReader":true}),
        )
        .unwrap();
        for html in [
            result["html"].as_str().unwrap(),
            result["reader"]["html"].as_str().unwrap(),
        ] {
            assert!(!html.contains("tracker.example"), "{html}");
            assert!(!html.contains("file:"), "{html}");
            assert!(!html.contains("background="), "{html}");
        }
    }
    let result=sanitize("<img src='https://cdn.example.com/image'>",&json!({"allowRemoteImages":true,"remoteImageData":{"https://cdn.example.com/image":"data:image/png;base64,PHN2Zy8+"}})).unwrap();
    assert!(!result["html"].as_str().unwrap().contains("<img"));
}

#[test]
fn input_tree_and_expansion_have_explicit_bounds() {
    assert_eq!(
        parse(&"x".repeat(tree::MAX_INPUT + 1)).err(),
        Some("html_too_large")
    );
    assert_eq!(parse(&"<br>".repeat(tree::MAX_NODES - 1)).err(), None);
    assert_eq!(
        parse(&"<br>".repeat(tree::MAX_NODES)).err(),
        Some("html_too_complex")
    );
    let deep = format!("{}kept{}", "<div>".repeat(5000), "</div>".repeat(5000));
    let result = sanitize(&deep, &json!({"withReader":true})).unwrap();
    assert!(result["html"].as_str().unwrap().contains("kept"));
    let links = format!(
        "{}{}{}",
        "<a href='https://example.org'>".repeat(100),
        "<p>line</p>".repeat(1000),
        "</a>".repeat(100)
    );
    let result = sanitize(&links, &json!({"withReader":true})).unwrap();
    assert!(result["reader"]["complexity"]["tags"].as_u64().unwrap() < 10000);
}

fn rendered_node_count(node: &Value) -> usize {
    1 + node
        .get("children")
        .and_then(Value::as_array)
        .map(|children| children.iter().map(rendered_node_count).sum())
        .unwrap_or(0)
}

#[test]
fn rendered_documents_count_emitted_text_and_element_nodes() {
    let at_limit = format!("{}x", "x<br>".repeat((tree::MAX_NODES - 2) / 2));
    let rendered = sanitize(&at_limit, &json!({"withReader":true})).unwrap();
    assert_eq!(rendered_node_count(&rendered["document"]), tree::MAX_NODES);

    let over_limit = "x<br>".repeat(60_000);
    assert_eq!(
        sanitize(&over_limit, &json!({"withReader":true})).unwrap_err(),
        "html_too_complex"
    );
}

#[test]
#[ignore = "Run via make test-qml with Qt installed"]
fn native_output_cannot_trigger_qt_resource_requests() {
    use std::{
        io::{Read, Write},
        sync::{
            Arc,
            atomic::{AtomicBool, AtomicUsize, Ordering},
        },
        time::Duration,
    };
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!("http://{}/image.png", listener.local_addr().unwrap());
    let count = Arc::new(AtomicUsize::new(0));
    let stopped = Arc::new(AtomicBool::new(false));
    let seen = count.clone();
    let stop = stopped.clone();
    let server = std::thread::spawn(move || {
        while !stop.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let mut request = [0; 8192];
                    let _ = stream.read(&mut request);
                    seen.fetch_add(1, Ordering::SeqCst);
                    let _=stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nContent-Type: image/png\r\nConnection: close\r\n\r\n\x89PNG\r\n\x1a\n");
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(2))
                }
                Err(_) => break,
            }
        }
    });
    let directory = std::env::temp_dir().join(format!(
        "omamail-native-html-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&directory).unwrap();
    let run = |documents: Vec<String>| {
        let qml = format!(
            "import QtQuick\nimport QtTest\nItem {{ width:400; height:200; property var documents: {}\nTextEdit {{ id: reader; width:400; height:200; textFormat: TextEdit.RichText }}\nTestCase {{ name: \"NativeHtmlResources\"; when: windowShown; function test_documents() {{ for (var i=0;i<documents.length;i++) {{ reader.text=documents[i]; wait(100); }} }} }}\n}}",
            serde_json::to_string(&documents).unwrap()
        );
        let path = directory.join("tst_native.qml");
        std::fs::write(&path, qml).unwrap();
        let output = std::process::Command::new(qml_runner())
            .arg("-input")
            .arg(path)
            .env("QT_QPA_PLATFORM", "offscreen")
            .env("QT_QUICK_BACKEND", "software")
            .env("QT_QPA_PLATFORMTHEME", "")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{} {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    };
    run(vec![format!("<img src='{url}'>")]);
    let positive = count.load(Ordering::SeqCst);
    assert!(
        positive > 0,
        "the Qt control must exercise actual network loading"
    );
    let attacks = [
        format!("<img src='{url}'>"),
        format!("<table background='{url}'><tr><td>body</td></tr></table>"),
        format!("<p style='background-image:&#117;rl({url})'>body</p>"),
        format!("<span><</span>img src='{url}'><p>body</p>"),
        format!("<span><\u{200b}img src='{url}'></span>"),
    ];
    let mut documents = vec![];
    for attack in attacks {
        let result = sanitize(
            &attack,
            &json!({"withReader":true,"keepColors":true,"allowRemoteImages":true}),
        )
        .unwrap();
        documents.push(result["html"].as_str().unwrap().into());
        documents.push(result["reader"]["html"].as_str().unwrap().into());
    }
    run(documents);
    let actual = count.load(Ordering::SeqCst);
    stopped.store(true, Ordering::SeqCst);
    server.join().unwrap();
    std::fs::remove_dir_all(directory).unwrap();
    assert_eq!(
        actual, positive,
        "native sanitized output must send no resource requests"
    );
}

fn qml_runner() -> std::path::PathBuf {
    if let Some(path) = std::env::var_os("QMLTESTRUNNER") {
        return path.into();
    }
    for candidate in ["qmltestrunner6", "qmltestrunner"] {
        if let Some(paths) = std::env::var_os("PATH") {
            for directory in std::env::split_paths(&paths) {
                let path = directory.join(candidate);
                if path.is_file() {
                    return path;
                }
            }
        }
    }
    for candidate in [
        "/usr/lib/qt6/bin/qmltestrunner",
        "/usr/lib/x86_64-linux-gnu/qt6/bin/qmltestrunner",
    ] {
        let path = std::path::PathBuf::from(candidate);
        if path.is_file() {
            return path;
        }
    }
    panic!("Qt resource verification requires qmltestrunner; set QMLTESTRUNNER to its path");
}

#[test]
fn attribute_names_and_nonanchor_urls_cannot_create_resource_markup() {
    let html=sanitize("<svg><image xlink:href='https://tracker.example/a'></image></svg><div a\"src='https://tracker.example/b' href='https://tracker.example/c'>visible</div>",&json!({"keepColors":true})).unwrap();
    let output = html["html"].as_str().unwrap();
    assert!(!output.contains("tracker.example"));
    assert!(output.contains("visible"));
    let input = format!("<div {}>body</div>", "a='x' ".repeat(1025));
    assert_eq!(parse(&input).err(), Some("html_too_complex"));
    for limit in [json!(-1), json!(0), Value::Null] {
        let result = sanitize(
            "<img src='https://cdn.example.com/a'>",
            &json!({"maxImages":limit}),
        )
        .unwrap();
        assert_eq!(result["remoteImages"], 0);
        assert_eq!(result["remoteImageSources"], json!([]));
    }
}

// A picture the reader approved arrives as a data URI in the document. Its
// bytes are not markup Qt has to lay out, so one large picture must not turn a
// small message into the plain-text refusal the moment its pictures load.
#[test]
fn approved_image_bytes_do_not_make_a_small_message_too_heavy() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    png.resize(300_000, 0);
    let data = format!("data:image/png;base64,{}", STANDARD.encode(&png));
    let source = "<p>Hello</p><img src='https://cdn.example.com/hero.png'><p>Bye</p>";
    let blocked = sanitize(
        source,
        &json!({"allowRemoteImages":false,"withReader":true}),
    )
    .unwrap();
    assert_eq!(blocked["tooHeavy"], false);
    let shown = sanitize(
        source,
        &json!({"allowRemoteImages":true,"withReader":true,
            "remoteImageData":{"https://cdn.example.com/hero.png":data}}),
    )
    .unwrap();
    assert!(shown["html"].as_str().unwrap().contains("<img"));
    assert_eq!(shown["tooHeavy"], false, "{}", shown["complexity"]);
    assert_eq!(
        shown["reader"]["tooHeavy"], false,
        "{}",
        shown["reader"]["complexity"]
    );
    // The bound on markup itself still holds.
    let markup = format!("<p>{}</p>", "x".repeat(130_000));
    assert_eq!(sanitize(&markup, &json!({})).unwrap()["tooHeavy"], true);
}

#[test]
fn inline_and_remote_images_share_the_count_budget() {
    let data = "DATA:image/png;base64,iVBORw0KGgoA";
    let source = format!(
        "<p>Body</p>{}<img src='https://cdn.example.com/remote'>",
        format!("<img src='{data}' alt='inline'>").repeat(1000)
    );
    let result = sanitize(
        &source,
        &json!({"maxImages":1,"withReader":true,
        "allowRemoteImages":true,"remoteImageData":{"https://cdn.example.com/remote":data}}),
    )
    .unwrap();
    for value in [&result, &result["reader"]] {
        let html = value["html"].as_str().unwrap();
        assert_eq!(html.matches("<img ").count(), 1);
        assert!(!html.contains("https://"));
        assert_eq!(value["blockedImages"], 1000);
    }
    let refused = sanitize(&source, &json!({"maxImages":0,"withReader":true})).unwrap();
    assert!(!refused["html"].as_str().unwrap().contains("<img"));
    assert!(!refused["reader"]["html"].as_str().unwrap().contains("<img"));
}

#[test]
fn rendered_remote_image_bytes_have_an_aggregate_budget() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    png.resize(4 * 1024 * 1024, 0);
    let data = format!("data:image/png;base64,{}", STANDARD.encode(png));
    let source = "<p>Body remains visible</p><img src='https://cdn.example.com/hero'>".to_owned()
        + &"<img src='https://cdn.example.com/hero'>".repeat(3);
    let result = sanitize(
        &source,
        &json!({"withReader":true,"allowRemoteImages":true,
        "remoteImageData":{"https://cdn.example.com/hero":data}}),
    )
    .unwrap();
    for value in [&result, &result["reader"]] {
        let html = value["html"].as_str().unwrap();
        assert_eq!(html.matches("<img ").count(), 2);
        assert!(html.contains("Body remains visible"));
        assert!(html.len() < 16 * 1024 * 1024);
        assert_eq!(value["blockedImages"], 2);
        assert_eq!(value["tooHeavy"], false);
        assert!(!html.contains("https://"));
    }
}

#[test]
fn table_parts_stay_in_their_own_table() {
    let tree = |source: &str| tree::serialize(&tree::parse(source).unwrap()).unwrap();
    // A stray row inside a cell closes the cell; its own </td> and </tr> then
    // match nothing in that table instead of closing the table around it.
    assert_eq!(
        tree(
            "<table><tr><td>a<table><tr><td>in<tr><td>in2</td></tr></td></tr></table>out</td><td>c</td></tr></table>"
        ),
        "<table><tr><td>a<table><tr><td>in</td></tr><tr><td>in2</td></tr></table>out</td><td>c</td></tr></table>"
    );
    assert_eq!(
        tree("<table><tr><td><div>a<tr><td>b</table>"),
        "<table><tr><td><div>a</div></td></tr><tr><td>b</td></tr></table>"
    );
    assert_eq!(tree("<div>a</td>b</tr>c</div>"), "<div>abc</div>");
    assert_eq!(
        tree("<table><tr><td><table><tr><td>x</td></tr></table></td><td>y</td></tr></table>"),
        "<table><tr><td><table><tr><td>x</td></tr></table></td><td>y</td></tr></table>"
    );
}

#[test]
fn a_centred_picture_cell_keeps_its_centring_when_its_table_flattens() {
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let html = format!(
        "<table><tr><td align='center'><a href='https://example.com'><img src='{png}' width='120' height='30' alt='Logo'></a></td></tr>\
         <tr><td style='text-align:center'>Some words</td></tr>\
         <tr><td><img src='{png}' width='120' height='30' alt='Left'></td></tr></table>"
    );
    let out = sanitize(&html, &json!({})).unwrap();
    let html = out["html"].as_str().unwrap();
    assert!(
        html.contains("<table><tr><td align=\"center\"><a href=\"https://example.com\"><img"),
        "{html}"
    );
    assert_eq!(html.matches("<table").count(), 1, "{html}");
}

#[test]
fn a_row_of_captioned_pictures_keeps_its_columns_in_both_documents() {
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let cell = |name: &str| {
        format!(
            "<td align='center'><a href='https://example.com/{name}'><img src='{png}' width='180' height='120' alt='{name}'></a><br>{name} $19</td>"
        )
    };
    // One row in its own table, as a product grid often sends each row.
    let html = format!(
        "<table role='presentation'><tr>{}<td>&nbsp;</td>{}{}</tr></table>\
         <table role='presentation'><tr><td><img src='{png}' width='80' alt='Story'></td><td><h3>Story</h3><p>Words</p></td></tr></table>",
        cell("Jacket"),
        cell("Boots"),
        cell("Hat")
    );
    let out = sanitize(&html, &json!({"withReader": true})).unwrap();
    let original = out["html"].as_str().unwrap();
    assert_eq!(original.matches("<table").count(), 1, "{original}");
    assert_eq!(original.matches("<td").count(), 4, "{original}");
    assert!(original.contains("<td align=\"center\">"), "{original}");
    let reader = out["reader"]["html"].as_str().unwrap();
    assert_eq!(reader.matches("<table").count(), 1, "{reader}");
    // The spacer cell leaves; the story row (a heading and prose) reads as blocks.
    assert_eq!(reader.matches("<td").count(), 3, "{reader}");
    assert!(reader.contains("Jacket $19"), "{reader}");
}

#[test]
fn original_keeps_the_senders_centring_and_with_colors_its_backgrounds() {
    let source = "<center><table bgcolor='#1d2a44'><tr><td style='text-align:center;background-color:#e74c3c;color:#fff'>Shop</td></tr></table></center><p align='center'>Hi</p>";
    let kept = sanitize(source, &json!({"keepColors":true,"withReader":true})).unwrap();
    let html = kept["html"].as_str().unwrap();
    assert!(html.contains("<div align=\"center\">"), "{html}");
    assert!(html.contains("bgcolor=\"#1d2a44\""), "{html}");
    assert!(html.contains("text-align:center"), "{html}");
    assert!(html.contains("background-color:#e74c3c"), "{html}");
    assert!(html.contains("<p align=\"center\">"), "{html}");
    // A painted one-cell table is a button: as wide as its label.
    let button = sanitize(
        "<table align='center'><tr><td bgcolor='#e74c3c'><a href='https://example.com/'>Go</a></td></tr></table>",
        &json!({"keepColors":true}),
    )
    .unwrap();
    let html = button["html"].as_str().unwrap();
    assert!(
        html.contains("bgcolor=\"#e74c3c\" data-table=\"\""),
        "{html}"
    );
    // Reading is rebuilt in the app's own type: no colour, no alignment.
    let reading = kept["reader"]["html"].as_str().unwrap();
    assert!(
        !reading.contains("center") && !reading.contains('#'),
        "{reading}"
    );
    // Without the option the colours go; the centring stays.
    let plain = sanitize(source, &json!({})).unwrap();
    let html = plain["html"].as_str().unwrap();
    assert!(
        !html.contains("bgcolor") && !html.contains("#e74c3c"),
        "{html}"
    );
    assert!(html.contains("<p align=\"center\">"), "{html}");
}

#[test]
fn original_keeps_a_row_of_stories_as_columns() {
    let story = |name: &str| {
        format!(
            "<td valign='top'><img src='data:image/png;base64,iVBORw0KGgo=' width='280' alt='{name}'><h3>{name}</h3><p>Five routes for short days.</p></td>"
        )
    };
    let source = format!(
        "<table role='presentation'><tr>{}{}</tr></table>",
        story("Winter"),
        story("Gear")
    );
    let kept = sanitize(&source, &json!({"withReader":true})).unwrap();
    let html = kept["html"].as_str().unwrap();
    assert!(html.contains("<table><tr><td"), "{html}");
    assert!(html.contains("<h3>Gear</h3>"), "{html}");
    // The migration oracle (no reader layout) still reads them in turn.
    let oracle = sanitize(&source, &json!({"dropCentring":true})).unwrap();
    assert!(
        !oracle["html"].as_str().unwrap().contains("<table"),
        "{oracle}"
    );
    // A row with an article in it is not a story row.
    let long = format!(
        "<table><tr>{}<td><img src='data:image/png;base64,iVBORw0KGgo=' alt='x'><p>{}</p></td></tr></table>",
        story("Winter"),
        "word ".repeat(60)
    );
    let flat = sanitize(&long, &json!({})).unwrap();
    assert!(!flat["html"].as_str().unwrap().contains("<table"), "{flat}");
}

#[test]
fn rawtext_elements_and_attribute_angle_brackets_do_not_bypass_sanitizer() {
    for tag in ["xmp", "noembed", "noframes"] {
        let source = format!(
            "<p>Alice</p><{tag}><p title=\"</{tag}><script>alert(1)</script>\"></p></{tag}>"
        );
        let cleaned = sanitize(&source, &json!({})).unwrap();
        let html = cleaned["html"].as_str().unwrap();
        assert!(!html.contains(&format!("<{tag}")), "{html}");
        assert!(!html.contains("alert(1)"), "{html}");
        let sig = crate::message::signature::import_html(&source, &json!({})).unwrap();
        let sig_html = sig["html"].as_str().unwrap();
        assert!(!sig_html.contains(&format!("<{tag}")), "{sig_html}");
        assert!(!sig_html.contains("alert(1)"), "{sig_html}");
    }
    let attr_source = r#"<p title="a<b>c">Hello</p>"#;
    let cleaned = sanitize(attr_source, &json!({})).unwrap();
    assert_eq!(cleaned["html"], r#"<p title="a&lt;b&gt;c">Hello</p>"#);
}

#[test]
fn triple_encoded_css_entities_are_stripped() {
    let source = r#"<p style="background-image:&amp;amp;#117rl(https://example.invalid/pixel.png);display:&amp;amp;#110one">Alice</p>"#;
    let cleaned = sanitize(source, &json!({})).unwrap();
    let html = cleaned["html"].as_str().unwrap();
    assert!(!html.contains("117rl"), "{html}");
    assert!(!html.contains("110one"), "{html}");
    assert!(!html.contains("url("), "{html}");
    let sig = crate::message::signature::import_html(source, &json!({})).unwrap();
    let sig_html = sig["html"].as_str().unwrap();
    assert!(!sig_html.contains("117rl"), "{sig_html}");
    assert!(!sig_html.contains("110one"), "{sig_html}");
}

#[test]
fn backslash_authority_delimiter_blocks_non_public_hosts() {
    assert!(!is_public_url(r"https://127.0.0.1\@example.com"));
    assert!(!is_public_url(r"http://localhost\@example.com"));
    assert!(!is_public_url("https://127.0.0.1&bsol;@example.com"));
    assert!(!is_public_url("https://127.0.0.1&num;@example.com"));
    let sig = crate::message::signature::import_html(
        r#"<p>Alice <a href="https://127.0.0.1\@example.com">link</a></p>"#,
        &json!({}),
    )
    .unwrap();
    assert!(!sig["html"].as_str().unwrap().contains("127.0.0.1"));
    assert!(is_public_url("https://example.com/path"));
    assert!(is_public_url("https://example.com/path?a=1&b=2"));
    assert!(is_public_url("https://example.com/path?a=1&amp;b=2"));
}

#[test]
fn reader_hides_display_none_table_cells_and_list_items() {
    let source = concat!(
        "<table><tr><td style=\"display:none\">Hidden preheader</td><td>Visible body</td></tr></table>",
        "<table><tr style=\"display:none\"><td>Hidden row</td><td>Also hidden</td></tr>",
        "<tr><td>Visible row</td><td>Second cell</td></tr></table>",
        "<ul><li style=\"display:none\">Hidden item</li><li>Visible item</li></ul>",
    );
    let cleaned = sanitize(source, &json!({"withReader": true})).unwrap();
    let reader_html = cleaned["reader"]["html"].as_str().unwrap();
    assert!(!reader_html.contains("Hidden preheader"), "{reader_html}");
    assert!(!reader_html.contains("Hidden row"), "{reader_html}");
    assert!(!reader_html.contains("Hidden item"), "{reader_html}");
    assert!(reader_html.contains("Visible body"), "{reader_html}");
    assert!(reader_html.contains("Visible item"), "{reader_html}");
}

#[test]
fn reader_leaves_out_hidden_sections_and_keeps_columns_aligned() {
    let read = |source: &str| {
        let cleaned = sanitize(source, &json!({"withReader": true})).unwrap();
        cleaned["reader"]["html"].as_str().unwrap().to_owned()
    };
    let section = read(concat!(
        "<table><tbody style=\"display:none\"><tr><td>HID1</td><td>HID2</td></tr></tbody>",
        "<tbody><tr><td>a</td><td>b</td></tr></tbody></table>",
    ));
    assert_eq!(section, "<table><tr><td>a</td><td>b</td></tr></table>");
    // A cell with undrawn text still holds its column's place.
    let spacer = read(concat!(
        "<table><tr><td style=\"font-size:0\">Undrawn</td><td>Price</td></tr>",
        "<tr><td>Widget</td><td>$5</td></tr></table>",
    ));
    assert_eq!(
        spacer,
        "<table><tr><td></td><td>Price</td></tr><tr><td>Widget</td><td>$5</td></tr></table>"
    );
    let picture = r#"<td style="display:none"><img src="cid:a" width="200" height="200"></td>"#;
    let pictures = read(&format!(
        "<p>Shown</p><table><tr>{picture}{picture}</tr></table>"
    ));
    assert_eq!(pictures, "<p>Shown</p>");
}

#[test]
fn a_style_reads_back_as_the_text_the_policy_checked() {
    // One layer of encoding more than the policy decodes, and a reference it
    // does not know: a browser would decode either one into `url(`. A picture
    // inside has its parent's style read and written a second time.
    let deep = format!(
        "&{}#117rl(https://example.invalid/pixel.png)",
        "amp;".repeat(8)
    );
    for (value, written) in [
        (deep.as_str(), ""),
        (
            "&bsol;75rl(https://example.invalid/pixel.png)",
            r#" style="background-image:&amp;bsol;75rl(https://example.invalid/pixel.png)""#,
        ),
    ] {
        for inside in ["Alice", r#"Alice<img src="cid:a">"#] {
            let source = format!(r#"<p style="background-image:{value}">{inside}</p>"#);
            let cleaned = sanitize(&source, &json!({"keepColors": true})).unwrap();
            let html = cleaned["html"].as_str().unwrap();
            assert!(html.starts_with(&format!("<p{written}>Alice")), "{html}");
        }
        let source = format!(r#"<p style="background-image:{value}">Alice</p>"#);
        let sig = crate::message::signature::import_html(&source, &json!({})).unwrap();
        assert_eq!(sig["html"], format!("<p{written}>Alice</p>"));
    }
}
