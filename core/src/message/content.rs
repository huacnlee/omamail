//! Provider-neutral message content prepared outside the QML event loop.
use super::MAX_MESSAGE;
use chrono::{DateTime, Datelike, Local, Timelike, Utc};
use regex::Regex;
use serde_json::{Value, json};
use std::sync::OnceLock;
type Result<T> = std::result::Result<T, &'static str>;
fn text(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}
fn number(v: &Value) -> f64 {
    v.as_f64()
        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        .filter(|n| n.is_finite())
        .unwrap_or(0.0)
}
/// Collapses whitespace, treating the invisible characters that mail
/// preheaders pad with (zero-width spaces and joiners, the combining grapheme
/// joiner, soft hyphens (not the zero-width joiner emoji sequences need), blank fillers) as whitespace too, so a snippet never
/// starts with a blank run.
fn collapse(s: &str) -> String {
    s.split(|c: char| c.is_whitespace() || is_invisible(c))
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}
fn is_invisible(c: char) -> bool {
    matches!(
        c,
        '\u{00AD}' | '\u{034F}' | '\u{115F}' | '\u{1160}' | '\u{180E}' | '\u{200B}' | '\u{200C}' | '\u{200E}' | '\u{200F}'
            | '\u{2060}'..='\u{2064}' | '\u{2800}' | '\u{3164}' | '\u{FEFF}' | '\u{FFA0}'
    )
}
pub fn header(message: &Value, name: &str) -> String {
    part_header(&message["payload"], name)
}
fn part_header(part: &Value, name: &str) -> String {
    part["headers"]
        .as_array()
        .and_then(|headers| {
            headers
                .iter()
                .find(|h| text(&h["name"]).eq_ignore_ascii_case(name))
        })
        .map(|h| text(&h["value"]).into())
        .unwrap_or_default()
}
fn bytes64(value: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(value.len() * 3 / 4);
    let mut buffer = 0u32;
    let mut bits = 0;
    for b in value.bytes() {
        let n = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => continue,
        };
        buffer = (buffer << 6) | u32::from(n);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
        }
    }
    out
}
fn utf8(bytes: &[u8]) -> String {
    let mut out = String::new();
    let mut at = 0;
    while at < bytes.len() {
        match std::str::from_utf8(&bytes[at..]) {
            Ok(s) => {
                out.push_str(s);
                break;
            }
            Err(e) => {
                let n = e.valid_up_to();
                out.push_str(std::str::from_utf8(&bytes[at..at + n]).unwrap());
                at += n;
                if at < bytes.len() {
                    out.push(char::from(bytes[at]));
                    at += 1;
                }
            }
        }
    }
    out
}
fn decode(charset: &str, bytes: &[u8]) -> String {
    let charset = charset.trim().to_ascii_lowercase();
    let encoding = encoding_rs::Encoding::for_label(charset.as_bytes());
    // Preserve the existing repair for UTF-8 sent under a single-byte label.
    // The alias's canonical name also covers cp1251, latin2, and friends.
    let name = encoding.map_or(charset.as_str(), |e| e.name());
    // KOI8-R/U too: Gmail's API returns some KOI8-labelled parts already as
    // UTF-8 (#385), and Cyrillic KOI8 text is practically never valid UTF-8.
    let single_byte = name.starts_with("windows-125")
        || name.starts_with("ISO-8859")
        || name.starts_with("KOI8-")
        || charset.starts_with("iso-8859")
        || charset.starts_with("windows-125")
        || charset.starts_with("us-ascii")
        || charset.is_empty();
    if single_byte && let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_owned();
    }
    match encoding {
        // A MIME charset labels these octets; a BOM must not silently select
        // another decoder. Malformed legacy sequences become replacement chars.
        Some(encoding) if encoding != encoding_rs::UTF_8 => {
            encoding.decode_without_bom_handling(bytes).0.into_owned()
        }
        // Keep the established permissive fallback for UTF-8 and unknown labels.
        _ => utf8(bytes),
    }
}
pub fn decoded_header(value: &str) -> String {
    if !value.contains("=?") {
        return value.into();
    }
    static WORDS: OnceLock<Regex> = OnceLock::new();
    let re = WORDS.get_or_init(|| Regex::new(r"=\?([^?]+)\?([BbQq])\?([^?]*)\?=").unwrap());
    let mut out = String::new();
    let mut end = 0;
    let mut previous = false;
    for cap in re.captures_iter(value) {
        let whole = cap.get(0).unwrap();
        let between = &value[end..whole.start()];
        if !(previous && between.chars().all(char::is_whitespace)) {
            out.push_str(between);
        }
        let bytes = if cap[2].eq_ignore_ascii_case("b") {
            bytes64(&cap[3])
        } else {
            let input = cap[3].as_bytes();
            let mut result = Vec::new();
            let mut at = 0;
            while at < input.len() {
                if input[at] == b'='
                    && at + 2 < input.len()
                    && input[at + 1].is_ascii_hexdigit()
                    && input[at + 2].is_ascii_hexdigit()
                {
                    result.push(
                        u8::from_str_radix(
                            std::str::from_utf8(&input[at + 1..at + 3]).unwrap(),
                            16,
                        )
                        .unwrap(),
                    );
                    at += 3;
                } else {
                    result.push(if input[at] == b'_' { b' ' } else { input[at] });
                    at += 1;
                }
            }
            result
        };
        out.push_str(&decode(&cap[1], &bytes));
        end = whole.end();
        previous = true;
    }
    out.push_str(&value[end..]);
    out
}
pub fn address(value: &str) -> Value {
    let raw = decoded_header(value);
    let raw = raw.trim();
    let mut name = String::new();
    let email = if raw.ends_with('>') {
        if let Some(at) = raw.rfind('<') {
            let phrase = raw[..at].trim();
            let phrase = phrase
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .unwrap_or(phrase);
            let mut chars = phrase.chars();
            while let Some(c) = chars.next() {
                name.push(if c == '\\' {
                    chars.next().unwrap_or(c)
                } else {
                    c
                });
            }
            name = name.trim().into();
            raw[at + 1..raw.len() - 1].trim().to_owned()
        } else {
            raw.into()
        }
    } else {
        raw.into()
    };
    if name.is_empty()
        && let Some((local, _)) = email.split_once('@')
        && !local.is_empty()
    {
        name = local.into();
    }
    json!({"name":name,"email":email,"display":if name.is_empty(){&email}else{&name}})
}
pub fn addresses(value: &str) -> Vec<Value> {
    let mut quotes = false;
    let mut angled = false;
    let mut escaped = false;
    let mut start = 0;
    let mut result = Vec::new();
    for (i, c) in value.char_indices() {
        // Inside quotes a backslash escapes the next character, so `"O\"Neil, Pat"`
        // stays one name.
        match c {
            _ if escaped => escaped = false,
            '\\' if quotes => escaped = true,
            '"' => quotes = !quotes,
            '<' => angled = true,
            '>' => angled = false,
            _ => {}
        }
        if c == ',' && !quotes && !angled {
            if !value[start..i].trim().is_empty() {
                result.push(address(&value[start..i]));
            }
            start = i + 1;
        }
    }
    if !value[start..].trim().is_empty() {
        result.push(address(&value[start..]));
    }
    result
}
/// Legacy list snippet text semantics, separate from the reader's HTML tree walk.
pub fn html_to_text(value: &str) -> String {
    static RULES: OnceLock<Vec<Regex>> = OnceLock::new();
    let rules = RULES.get_or_init(|| {
        [
            r"(?s)<!--[\s\S]*?-->",
            r"(?is)<script[\s\S]*?</script>",
            r"(?is)<style[\s\S]*?</style>",
            r#"(?i)<img\b(?:[^>"']|"[^"]*"|'[^']*')*>"#,
            r"(?i)<br\s*/?>",
            r"(?i)</(?:p|div|tr|li|h[1-6])>",
            r"(?i)<li[^>]*>",
            r"<[^>]+>",
            r"(?i)&nbsp;",
            r"(?i)&amp;",
            r"(?i)&lt;",
            r"(?i)&gt;",
            r"(?i)&quot;",
            r"(?i)&#39;|&apos;",
            r"&#([0-9]+);",
            r"&#x([0-9a-fA-F]+);",
            r"[ \t]+\n",
            r"\n{3,}",
        ]
        .iter()
        .map(|r| Regex::new(r).unwrap())
        .collect()
    });
    let mut out = value.to_owned();
    for re in &rules[..3] {
        out = re.replace_all(&out, "").into_owned();
    }
    let mut images = 0;
    out = rules[3]
        .replace_all(&out, |_: &regex::Captures| {
            images += 1;
            format!("[image {images}]")
        })
        .into_owned();
    for (i, replacement) in [
        (4, "\n"),
        (5, "\n"),
        (6, "• "),
        (7, ""),
        (8, " "),
        (9, "&"),
        (10, "<"),
        (11, ">"),
        (12, "\""),
        (13, "'"),
    ] {
        out = rules[i].replace_all(&out, replacement).into_owned();
    }
    for (i, radix) in [(14, 10), (15, 16)] {
        out = rules[i]
            .replace_all(&out, |c: &regex::Captures| {
                let n = u32::from_str_radix(&c[1], radix).unwrap_or(0) & 0xffff;
                char::from_u32(n).unwrap_or('\u{fffd}').to_string()
            })
            .into_owned();
    }
    out = rules[16].replace_all(&out, "\n").into_owned();
    out = rules[17].replace_all(&out, "\n\n").into_owned();
    out.trim().into()
}
fn date(message: &Value) -> Option<DateTime<Local>> {
    let millis = number(&message["internalDate"]);
    if millis > 0.0 {
        return DateTime::from_timestamp_millis(millis as i64).map(|d| d.with_timezone(&Local));
    }
    let header = header(message, "Date");
    DateTime::parse_from_rfc2822(&header)
        .or_else(|_| DateTime::parse_from_rfc3339(&header))
        .ok()
        .map(|d| d.with_timezone(&Local))
}
fn relative(date: Option<&DateTime<Local>>, now: i64) -> String {
    let Some(date) = date else {
        return String::new();
    };
    let reference = DateTime::from_timestamp_millis(now)
        .unwrap_or_else(Utc::now)
        .with_timezone(&Local);
    let elapsed = (reference.timestamp_millis() - date.timestamp_millis()).max(0);
    let minutes = elapsed / 60000;
    if minutes < 1 {
        return "now".into();
    }
    if minutes < 60 {
        return format!("{minutes}m");
    }
    if date.date_naive() == reference.date_naive() {
        return date.format("%H:%M").to_string();
    }
    if elapsed / 86400000 < 3 {
        return date.format("%a").to_string();
    }
    if elapsed / 86400000 < 365 {
        return format!("{} {}", date.format("%b"), date.day());
    }
    format!("{} {}, {}", date.format("%b"), date.day(), date.year())
}
fn thread(message: &Value) -> Value {
    let source = &message["thread"];
    let ids: Vec<_> = source["memberIds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| {
            let s = if v.is_null() {
                String::new()
            } else if let Some(s) = v.as_str() {
                s.into()
            } else {
                v.to_string()
            };
            let s = s.trim();
            if s.is_empty() {
                None
            } else {
                Some(s.to_owned())
            }
        })
        .collect();
    json!({"id":if text(&source["id"]).is_empty(){text(&message["threadId"]).trim()}else{text(&source["id"]).trim()},"count":ids.len(),"unread":source["unread"]==true,"flagged":source["flagged"]==true,"memberIds":ids})
}
/// A list-row summary, with dates serialized like JSON.stringify(Date).
pub fn summarize(message: &Value, now: i64) -> Result<Value> {
    if !message.is_object() {
        return Err("invalid_params");
    }
    let date = date(message);
    let subject = collapse(&decoded_header(&header(message, "Subject")));
    let thread = thread(message);
    let labels = message["labelIds"].as_array().cloned().unwrap_or_default();
    let has = |s: &str| labels.iter().any(|v| v == s);
    Ok(
        json!({"id":text(&message["id"]),"threadId":text(&message["threadId"]),"from":address(&header(message,"From")),"replyTo":address(&header(message,"Reply-To")),"messageId":header(message,"Message-ID"),"to":addresses(&header(message,"To")),"cc":addresses(&header(message,"Cc")),"bcc":addresses(&header(message,"Bcc")),"inReplyTo":header(message,"In-Reply-To"),"subjectDirection":super::direction::resolve_subject(if subject.is_empty(){"(no subject)"}else{&subject}, super::direction::AUTO),"subject":if subject.is_empty(){"(no subject)"}else{&subject},"snippet":collapse(&html_to_text(text(&message["snippet"]))),"date":date.as_ref().map(|d|d.with_timezone(&Utc).to_rfc3339_opts(chrono::SecondsFormat::Millis,true)),"time":relative(date.as_ref(),now),"fullTime":date.as_ref().map(|d|format!("{} {}, {} {:02}:{:02}",d.format("%b"),d.day(),d.year(),d.hour(),d.minute())).unwrap_or_default(),"thread":thread,"unread":has("UNREAD")||thread["unread"]==true,"starred":has("STARRED")||thread["flagged"]==true,"important":has("IMPORTANT"),"inInbox":has("INBOX"),"inTrash":has("TRASH"),"inSpam":has("SPAM"),"isSent":has("SENT"),"isDraft":has("DRAFT"),"labelIds":labels,"sizeEstimate":number(&message["sizeEstimate"]).floor().max(0.0) as u64}),
    )
}
fn disposition(part: &Value) -> String {
    part_header(part, "Content-Disposition")
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}
fn embedded_image(part: &Value) -> bool {
    if !text(&part["mimeType"])
        .to_ascii_lowercase()
        .starts_with("image/")
    {
        return false;
    }
    let disposition = disposition(part);
    disposition != "attachment"
        && (disposition == "inline" || !part_header(part, "Content-ID").trim().is_empty())
}
/// The largest part read as a picture or searched for `cid:` references.
const MAX_PART_BYTES: usize = 16 * 1024 * 1024;
/// The most pictures of its own one message is drawn with.
const MAX_PICTURES: usize = 64;
/// The parts of a message that are not containers, in document order. The walk
/// is bounded in depth and count.
fn leaves<'a>(part: &'a Value, depth: usize, budget: &mut usize, out: &mut Vec<&'a Value>) {
    if depth > 12 || *budget == 0 {
        return;
    }
    *budget -= 1;
    if let Some(children) = part["parts"].as_array().filter(|p| !p.is_empty()) {
        for child in children {
            leaves(child, depth + 1, budget, out);
        }
        return;
    }
    out.push(part);
}
/// Every Content-ID the message's HTML parts name with a `cid:` reference, in
/// the form `content_id` gives.
fn named_content_ids(parts: &[&Value]) -> std::collections::HashSet<String> {
    let mut named = std::collections::HashSet::new();
    for part in parts {
        let data = text(&part["body"]["data"]);
        if !text(&part["mimeType"])
            .to_ascii_lowercase()
            .starts_with("text/html")
            || data.len() > MAX_PART_BYTES * 4 / 3 + 4
        {
            continue;
        }
        named.extend(cid_references(&bytes64(data)));
    }
    named
}
/// The parts of a message that are its own HTML's pictures, in document order:
/// every embedded image part whose Content-ID the HTML names with a `cid:`
/// reference, with that ID as `cid:` sources name it (angle brackets dropped,
/// compared case-blind). Two parts may share one ID. The HTML is not decoded
/// for a message without such a part.
fn pictures(message: &Value) -> Vec<(String, &Value)> {
    let mut parts = Vec::new();
    leaves(&message["payload"], 0, &mut 4096, &mut parts);
    let mut found: Vec<(String, &Value)> = parts
        .iter()
        .filter(|part| embedded_image(part))
        .map(|part| (content_id(&part_header(part, "Content-ID")), *part))
        .filter(|(id, _)| !id.is_empty())
        .collect();
    if !found.is_empty() {
        let wanted = named_content_ids(&parts);
        found.retain(|(id, _)| wanted.contains(id));
    }
    found
}
/// The encoded bytes a picture part carries, unless there are none or more
/// than a picture may have.
fn carried(part: &Value) -> Option<&str> {
    let data = text(&part["body"]["data"]);
    (!data.is_empty() && data.len() <= MAX_PART_BYTES * 4 / 3 + 4).then_some(data)
}
/// The pictures a message carries for its own HTML to show and their bytes in
/// the resource, keyed by Content-ID; the first part with bytes wins an ID.
///
/// Bytes only, never a decision about them: the caller sniffs, shrinks and
/// refuses them the way it does a fetched picture. Parts no `cid:` reference
/// names are not decoded at all, and the walk is bounded so a message of many
/// or huge parts costs a known amount before anything is decoded.
pub(crate) fn inline_images(message: &Value) -> Vec<(String, Vec<u8>)> {
    let mut out: Vec<(String, Vec<u8>)> = Vec::new();
    for (id, part) in pictures(message) {
        if out.len() >= MAX_PICTURES {
            break;
        }
        if let Some(data) = carried(part)
            && !out.iter().any(|(known, _)| *known == id)
        {
            out.push((id, bytes64(data)));
        }
    }
    out
}
/// A picture `inline_images` cannot give because the provider sent only the
/// part's locator.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct MissingPicture {
    pub id: String,
    pub attachment_id: String,
    pub size: usize,
}
/// The most encoded picture bytes one resource is ever filled with.
pub(crate) const MAX_PICTURE_DATA: usize = crate::cache::MAX_BODY;
/// The pictures still to be asked of the provider, in document order. They are
/// taken, by the size the provider declares, as long as the filled message fits
/// the record the resource cache keeps: one that did not would be downloaded
/// again at every open.
pub(crate) fn missing_pictures(message: &Value) -> Vec<MissingPicture> {
    // The record's own fields, and the padding and JSON around each picture.
    const OVERHEAD: usize = 64 * 1024;
    let pictures = pictures(message);
    let mut known: std::collections::HashSet<_> = pictures
        .iter()
        .filter(|(_, part)| carried(part).is_some())
        .map(|(id, _)| id.as_str())
        .collect();
    if pictures.iter().all(|(id, _)| known.contains(id.as_str())) {
        return Vec::new();
    }
    let used = serde_json::to_vec(message).map_or(usize::MAX, |bytes| bytes.len());
    let mut left = MAX_PICTURE_DATA.saturating_sub(used.saturating_add(OVERHEAD)) / 4 * 3;
    let mut out = Vec::new();
    for (id, part) in &pictures {
        let attachment_id = text(&part["body"]["attachmentId"]);
        let size = number(&part["body"]["size"]).max(0.0) as usize;
        if known.len() >= MAX_PICTURES {
            break;
        }
        if attachment_id.is_empty() || size > left || !known.insert(id.as_str()) {
            continue;
        }
        left -= size;
        out.push(MissingPicture {
            id: id.clone(),
            attachment_id: attachment_id.into(),
            size,
        });
    }
    out
}
/// Puts a missing picture's encoded bytes into its part.
pub(crate) fn fill_picture(message: &mut Value, picture: &MissingPicture, data: String) {
    fn find<'a>(
        part: &'a mut Value,
        picture: &MissingPicture,
        depth: usize,
    ) -> Option<&'a mut Value> {
        if depth > 12 {
            return None;
        }
        if part["parts"].as_array().is_some_and(|p| !p.is_empty()) {
            return part["parts"]
                .as_array_mut()?
                .iter_mut()
                .find_map(|child| find(child, picture, depth + 1));
        }
        (part["body"]["attachmentId"] == picture.attachment_id
            && content_id(&part_header(part, "Content-ID")) == picture.id)
            .then_some(part)
    }
    if let Some(part) = find(&mut message["payload"], picture, 0) {
        part["body"]["data"] = Value::String(data);
    }
}
/// Fills the missing pictures `cached`, an earlier copy of the same message,
/// already has. A locator may change between two reads of one message (Gmail's
/// does), so the Content-ID and the declared size tell the part.
pub(crate) fn reuse_pictures(message: &mut Value, cached: &Value) {
    let held = pictures(cached);
    for picture in missing_pictures(message) {
        if let Some(data) = held
            .iter()
            .filter(|(id, part)| {
                *id == picture.id && number(&part["body"]["size"]) == picture.size as f64
            })
            .find_map(|(_, part)| carried(part))
        {
            fill_picture(message, &picture, data.to_owned());
        }
    }
}
/// Every `cid:` reference in an HTML body, in the form `content_id` gives.
/// Read from the bytes, so any ASCII-compatible charset will do.
fn cid_references(html: &[u8]) -> std::collections::HashSet<String> {
    let mut found = std::collections::HashSet::new();
    let mut at = 0;
    while at + 4 <= html.len() && found.len() < 1024 {
        if !html[at..at + 4].eq_ignore_ascii_case(b"cid:") {
            at += 1;
            continue;
        }
        let start = at + 4;
        let mut end = start;
        while end < html.len()
            && end - start < 1024
            && !matches!(
                html[end],
                b'"' | b'\'' | b'<' | b'>' | b')' | b' ' | b'\t' | b'\r' | b'\n'
            )
        {
            end += 1;
        }
        let id = content_id(&String::from_utf8_lossy(&html[start..end]));
        if !id.is_empty() {
            found.insert(id);
        }
        at = end.max(start);
    }
    found
}
/// The bytes of one attachment as the message resource carries them, found by
/// its locator. `None` when the resource holds only the locator (the provider
/// fetches those parts on request) or the part is larger than a picture may be.
pub(crate) fn attachment_bytes(message: &Value, attachment_id: &str) -> Option<Vec<u8>> {
    fn find<'a>(part: &'a Value, id: &str, depth: usize, left: &mut usize) -> Option<&'a str> {
        if depth > 12 || *left == 0 {
            return None;
        }
        *left -= 1;
        if part["body"]["attachmentId"] == id {
            return part["body"]["data"].as_str().filter(|d| !d.is_empty());
        }
        part["parts"]
            .as_array()?
            .iter()
            .find_map(|p| find(p, id, depth + 1, left))
    }
    if attachment_id.is_empty() {
        return None;
    }
    let data = find(&message["payload"], attachment_id, 0, &mut 4096)?;
    (data.len() <= MAX_PART_BYTES * 4 / 3 + 4).then(|| bytes64(data))
}
/// A Content-ID header or a `cid:` reference reduced to the form both share.
/// RFC 2392 percent-encodes the URL form; the header has angle brackets.
pub(crate) fn content_id(value: &str) -> String {
    let value = value.trim();
    let value = match value.get(..4) {
        Some(scheme) if scheme.eq_ignore_ascii_case("cid:") => &value[4..],
        _ => value,
    };
    let value = value
        .trim()
        .trim_start_matches('<')
        .trim_end_matches('>')
        .trim();
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%'
            && at + 2 < bytes.len()
            && bytes[at + 1].is_ascii_hexdigit()
            && bytes[at + 2].is_ascii_hexdigit()
        {
            let hex = |b: u8| (b as char).to_digit(16).unwrap_or(0) as u8;
            out.push(hex(bytes[at + 1]) << 4 | hex(bytes[at + 2]));
            at += 3;
            continue;
        }
        out.push(bytes[at]);
        at += 1;
    }
    String::from_utf8_lossy(&out).to_lowercase()
}
/// The Content-IDs a message's HTML names, read from the message the first
/// time an embedded image part asks: most messages carry none.
struct Named<'a> {
    message: &'a Value,
    ids: std::cell::OnceCell<std::collections::HashSet<String>>,
}
impl Named<'_> {
    fn contains(&self, id: &str) -> bool {
        !id.is_empty()
            && self
                .ids
                .get_or_init(|| {
                    let mut parts = Vec::new();
                    leaves(&self.message["payload"], 0, &mut 4096, &mut parts);
                    named_content_ids(&parts)
                })
                .contains(id)
    }
}
/// An embedded image is left out of the attachment list only when the
/// message's HTML shows it. One that nothing names (a photo shared from a
/// phone, sent `inline` beside a plain-text body) has no other place to
/// appear, so it is listed.
fn attachment(part: &Value, named: &Named) -> bool {
    if embedded_image(part) {
        return !named.contains(&content_id(&part_header(part, "Content-ID")));
    }
    !text(&part["filename"]).is_empty() || disposition(part) == "attachment"
}
fn decode_part(part: &Value) -> Result<String> {
    let data = text(&part["body"]["data"]);
    if data.len() > MAX_MESSAGE * 4 / 3 + 4 {
        return Err("message_too_large");
    }
    static CHARSET: OnceLock<Regex> = OnceLock::new();
    let re = CHARSET.get_or_init(|| {
        Regex::new(r#"(?i)(?:^|;)\s*charset\s*=\s*(?:"([^"]*)"|([^;\s]+))"#).unwrap()
    });
    let mime = text(&part["mimeType"]);
    let header = part_header(part, "Content-Type");
    let charset = re
        .captures(mime)
        .or_else(|| re.captures(&header))
        .and_then(|c| c.get(1).or_else(|| c.get(2)).map(|m| m.as_str().to_owned()))
        .unwrap_or_else(|| "utf-8".into());
    Ok(decode(&charset, &bytes64(data)))
}
fn walk(
    part: &Value,
    depth: usize,
    budget: &mut usize,
    plain: &mut String,
    html: &mut String,
    files: &mut Vec<Value>,
    named: &Named,
) -> Result<()> {
    if depth > 12 {
        return Ok(());
    }
    if *budget == 0 {
        return Err("too_many_mime_parts");
    }
    *budget -= 1;
    let is_attachment = attachment(part, named);
    if is_attachment && !text(&part["body"]["attachmentId"]).is_empty() {
        files.push(json!({"filename":decoded_header(if text(&part["filename"]).is_empty(){"attachment"}else{text(&part["filename"])}),"mimeType":if text(&part["mimeType"]).is_empty(){"application/octet-stream"}else{text(&part["mimeType"])},"size":number(&part["body"]["size"]).floor().max(0.0) as u64,"attachmentId":text(&part["body"]["attachmentId"])}));
    }
    if let Some(children) = part["parts"].as_array().filter(|p| !p.is_empty()) {
        for child in children {
            walk(child, depth + 1, budget, plain, html, files, named)?;
        }
    } else if !is_attachment {
        let mime = text(&part["mimeType"]).to_ascii_lowercase();
        if plain.is_empty() && mime.starts_with("text/plain") {
            *plain = decode_part(part)?;
        } else if html.is_empty() && mime.starts_with("text/html") {
            *html = decode_part(part)?;
        }
    }
    Ok(())
}
// Be conservative: angle-bracket prose is a legitimate plain alternative.
// Require nested markup, not merely a document-root name or closing tag in text.
fn markup_as_text(plain: &str) -> bool {
    let text = plain.trim();
    if !text.starts_with('<') || !text.ends_with('>') || !text.contains("</") {
        return false;
    }
    let Ok(root) = super::html::parse(text) else {
        return false;
    };
    if root
        .children
        .iter()
        .any(|n| n.kind == "text" && !n.text.trim().is_empty())
    {
        return false;
    }
    let Some(first) = root.children.iter().find(|n| n.kind != "text") else {
        return false;
    };
    if !matches!(
        first.name.as_str(),
        "html" | "head" | "body" | "div" | "table" | "style" | "center" | "span" | "p"
    ) {
        return false;
    }
    let begins_with_markup = |n: &super::html::Node| {
        n.children
            .iter()
            .find(|child| child.kind != "text" || !child.text.trim().is_empty())
            .is_some_and(|child| child.kind != "text")
    };
    // Style text alone is ambiguous too: require a nested structural sibling.
    if first.name == "style" {
        return root.children.iter().any(|n| {
            matches!(n.name.as_str(), "html" | "body" | "div" | "table") && begins_with_markup(n)
        });
    }
    begins_with_markup(first)
}
pub fn prepare(message: &Value, now: i64) -> Result<Value> {
    prepare_content(message, now, true)
}

/// Reader rendering derives HTML text, direction and image markers together.
/// Avoid the preliminary regex reading that this caller would discard.
pub(crate) fn prepare_for_render(message: &Value, now: i64) -> Result<Value> {
    prepare_content(message, now, false)
}

fn prepare_content(message: &Value, now: i64, read_html: bool) -> Result<Value> {
    let mut plain = String::new();
    let mut html = String::new();
    let mut files = Vec::new();
    walk(
        &message["payload"],
        0,
        &mut 4096,
        &mut plain,
        &mut html,
        &mut files,
        &Named {
            message,
            ids: std::cell::OnceCell::new(),
        },
    )?;
    let source = if !plain.is_empty() && !(markup_as_text(&plain) && !html.is_empty()) {
        "plain"
    } else if !html.is_empty() {
        "html"
    } else {
        ""
    };
    let body = if source == "plain" {
        plain.replace("\r\n", "\n")
    } else if read_html {
        html_to_text(&html)
    } else {
        String::new()
    };
    Ok(
        json!({"summary":summarize(message,now)?,"body":{"text":body,"source":source,"bodyDirection":super::direction::resolve_body(&body,super::direction::AUTO)},"html":html,"attachments":files}),
    )
}
pub fn request(method: &str, params: &Value) -> Result<Value> {
    if !params.is_object() {
        return Err("invalid_params");
    }
    if serde_json::to_vec(params)
        .map_err(|_| "invalid_params")?
        .len()
        > MAX_MESSAGE * 2
    {
        return Err("message_too_large");
    }
    if params.get("now").is_some_and(|v| v.as_i64().is_none()) {
        return Err("invalid_params");
    }
    let now = if params.get("now").is_some() {
        number(&params["now"]) as i64
    } else {
        Utc::now().timestamp_millis()
    };
    match method {
        "message.composeText" => {
            let summary = &params["summary"];
            let quote = if params.get("body").is_some() {
                let prefix = if summary["from"].is_object() {
                    format!(
                        "On {}, {} wrote:\n",
                        text(&summary["fullTime"]),
                        text(&summary["from"]["display"])
                    )
                } else {
                    String::new()
                };
                prefix
                    + &text(&params["body"])
                        .split('\n')
                        .map(|line| format!("> {line}"))
                        .collect::<Vec<_>>()
                        .join("\n")
            } else {
                text(&params["quote"]).to_owned()
            };
            let sign = text(&params["signature"]).trim();
            let parts: Vec<_> = [sign, quote.as_str()]
                .into_iter()
                .filter(|p| !p.is_empty())
                .collect();
            let body = if parts.is_empty() {
                String::new()
            } else {
                format!("\n\n{}", parts.join("\n\n"))
            };
            let subject = params
                .get("subject")
                .unwrap_or(&summary["subject"])
                .as_str()
                .unwrap_or("")
                .trim();
            let reply = if subject
                .get(..3)
                .is_some_and(|s| s.eq_ignore_ascii_case("re:"))
            {
                subject.to_owned()
            } else {
                format!(
                    "Re: {}",
                    if subject.is_empty() {
                        "(no subject)"
                    } else {
                        subject
                    }
                )
            };
            Ok(json!({"body":body,"quote":quote,"replySubject":reply}))
        }
        "message.summarize" => summarize(&params["message"], now),
        "message.prepare" => prepare(&params["message"], now),
        "message.summaries" => {
            let messages = params["messages"]
                .as_array()
                .filter(|v| v.len() <= 500)
                .ok_or("invalid_params")?;
            Ok(
                json!({"summaries":messages.iter().map(|m|summarize(m,now)).collect::<Result<Vec<_>>>()?}),
            )
        }
        _ => Err("unknown_method"),
    }
}

#[cfg(test)]
mod date_tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn list_dates_show_month_after_three_days_and_year_after_one_year() {
        let now = Local.with_ymd_and_hms(2026, 9, 12, 15, 0, 0).unwrap();
        for (year, month, day, expected) in [
            (2026, 9, 9, "Sep 9"),
            (2025, 12, 21, "Dec 21"),
            (2025, 9, 10, "Sep 10, 2025"),
        ] {
            let date = Local.with_ymd_and_hms(year, month, day, 15, 0, 0).unwrap();
            assert_eq!(relative(Some(&date), now.timestamp_millis()), expected);
        }
    }
}

#[cfg(test)]
mod content_id_tests {
    use super::content_id;

    // Content-ID is sender text: a non-ASCII value must not panic the reader
    // when its fourth byte falls inside a character (#558).
    #[test]
    fn content_id_accepts_non_ascii_values() {
        assert_eq!(content_id("日本語@example"), "日本語@example");
        assert_eq!(content_id("<é1@example>"), "é1@example");
        assert_eq!(content_id("ab日"), "ab日");
        assert_eq!(content_id("cid:日本語"), "日本語");
        assert_eq!(content_id(" CID:<Logo%40Example> "), "logo@example");
    }
}

#[cfg(test)]
mod picture_tests {
    use super::*;
    use base64::Engine;

    // A message whose pictures do not fit its cache record would download them
    // again at every open, so those that do not fit are never asked for.
    #[test]
    fn pictures_are_asked_for_only_while_the_message_still_fits_its_record() {
        const MIB: usize = 1024 * 1024;
        let message = |filler: usize| {
            let html = format!(
                "<img src=cid:a@x><img src=cid:b@x><!--{}-->",
                "x".repeat(filler)
            );
            let picture = |id: &str, size: usize| {
                json!({"mimeType":"image/png","headers":[{"name":"Content-ID","value":format!("<{id}>")}],
                    "body":{"attachmentId":id,"size":size}})
            };
            json!({"id":"m","payload":{"mimeType":"multipart/related","headers":[],"parts":[
                {"mimeType":"text/html","body":{"data":base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(html)}},
                picture("a@x", 9 * MIB), picture("b@x", 2 * MIB)]}})
        };
        let asked = |message: &Value| {
            missing_pictures(message)
                .into_iter()
                .map(|picture| picture.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(asked(&message(0)), ["a@x", "b@x"]);
        assert_eq!(asked(&message(4 * MIB)), ["b@x"]);
        let mut filled = message(0);
        for picture in missing_pictures(&filled) {
            let data = "A".repeat(picture.size.div_ceil(3) * 4);
            fill_picture(&mut filled, &picture, data);
        }
        assert!(serde_json::to_vec(&filled).unwrap().len() < crate::cache::MAX_BODY);
        assert!(asked(&filled).is_empty());
    }
}

#[cfg(test)]
mod collapse_tests {
    #[test]
    fn drops_preheader_padding() {
        let padded = "\u{200C}\u{00A0}\u{034F} \u{FEFF}\u{200B}Transaction Ref:\u{200C} FT123 \u{00AD}";
        assert_eq!(super::collapse(padded), "Transaction Ref: FT123");
    }
}
