//! Bounded native HTML preparation. Qt receives only the sanitized tree;
//! sender-controlled network resources are replaced with approved raster bytes.
macro_rules! re {
    ($pattern:literal) => {{
        static VALUE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        #[allow(clippy::regex_creation_in_loops)] // OnceLock compiles once, outside repeated work.
        let pattern = VALUE
            .get_or_init(|| regex::Regex::new($pattern).expect("constant HTML policy pattern"));
        pattern
    }};
}
mod policy;
mod reader;
#[cfg(test)]
mod tests;
mod tree;
pub(crate) use policy::decode as decode_entities;
pub use policy::is_public_url;
/// A `data:image/...;base64,` URI whose bytes carry a supported raster signature.
pub fn is_raster_data_image(s: &str) -> bool {
    policy::raster(s)
}
use policy::*;
use serde_json::{Value, json};
use std::collections::HashSet;
pub use tree::{Attr, Node, parse, serialize};
pub(crate) use tree::{MAX_DEPTH, MAX_NODES};

pub fn dropped(name: &str) -> bool {
    matches!(
        name,
        "script"
            | "style"
            | "iframe"
            | "object"
            | "embed"
            | "applet"
            | "noscript"
            | "meta"
            | "link"
            | "base"
            | "title"
            | "textarea"
            | "xmp"
            | "noembed"
            | "noframes"
    )
}
pub fn block(name: &str) -> bool {
    matches!(
        name,
        "p" | "div"
            | "tr"
            | "li"
            | "blockquote"
            | "section"
            | "article"
            | "header"
            | "footer"
            | "table"
            | "ul"
            | "ol"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
    )
}
pub fn table_part(name: &str) -> bool {
    matches!(
        name,
        "table" | "thead" | "tbody" | "tfoot" | "tr" | "td" | "th"
    )
}
pub fn rows<'a>(n: &'a Node, out: &mut Vec<&'a Node>) {
    for c in &n.children {
        if c.kind == "text" || c.name == "table" {
            continue;
        }
        if c.name == "tr" {
            out.push(c)
        }
        rows(c, out)
    }
}
pub fn grid(n: &Node) -> bool {
    let mut r = vec![];
    rows(n, &mut r);
    r.iter()
        .filter(|r| {
            r.children
                .iter()
                .filter(|c| matches!(c.name.as_str(), "td" | "th"))
                .count()
                >= 2
        })
        .count()
        >= 2
}
/// A layout table or one of its cells as a block. It keeps what draws it:
/// its style, its centring, and its background (only there when colours are
/// kept); a painted table also its width and that it was a table, which
/// Original sizes the painted box by.
fn as_block(n: &mut Node, centring: bool) {
    let style = n.attr("style").to_owned();
    // Backgrounds and centring both belong to the reader layout; without it
    // (signature import, the migration oracle) a block keeps only its style.
    let bg = if centring {
        n.attr("bgcolor").to_owned()
    } else {
        String::new()
    };
    let centred = centring && re!(r"(?i)^\s*center\b").is_match(n.attr("align"));
    let painted = centring && painted(n);
    let width = n.attr("width").to_owned();
    let table = n.name == "table" || n.has("data-table");
    n.name = "div".into();
    n.attrs.clear();
    if !style.is_empty() {
        n.set("style", &style)
    }
    if !bg.is_empty() {
        n.set("bgcolor", &bg)
    }
    // A table's `align` places the table, which only shows when it is painted.
    if centred && (!table || painted) {
        n.set("align", "center")
    }
    if painted && table {
        if !width.is_empty() {
            n.set("width", &width)
        }
        n.set("data-table", "")
    }
}
/// A centred cell that holds one picture (a logo, a banner, a button), with
/// at most its link around it: it keeps its centring as a one-cell table.
fn centred_picture(n: &Node) -> bool {
    fn pictures(n: &Node) -> Option<usize> {
        let mut count = 0;
        for c in &n.children {
            if c.kind == "text" {
                if !c.text.trim().is_empty() {
                    return None;
                }
                continue;
            }
            match c.name.as_str() {
                "img" => count += 1,
                "a" | "span" | "div" | "p" | "center" => count += pictures(c)?,
                _ => return None,
            }
        }
        Some(count)
    }
    let align = n.attr("align").trim().eq_ignore_ascii_case("center")
        || declarations(n.attr("style"))
            .iter()
            .any(|(k, v)| k == "text-align" && v.trim().eq_ignore_ascii_case("center"));
    matches!(n.name.as_str(), "td" | "th") && align && pictures(n) == Some(1)
}
fn as_centred_table(n: &mut Node) {
    let mut cell = Node::element("td");
    cell.set("align", "center");
    cell.children = std::mem::take(&mut n.children);
    let mut row = Node::element("tr");
    row.children = vec![cell];
    *n = Node::element("table");
    n.children = vec![row];
}
/// Images in `n`, or `None` when it holds anything but pictures, links and
/// inline text (a block, a list, a nested table): a cell of a picture grid.
fn picture_content(n: &Node) -> Option<usize> {
    cell_content(n, false)
}
/// Images in `n` when it holds only pictures, links, inline text and, with
/// `headings`, headings: what a picture grid's or a story row's cell holds.
fn cell_content(n: &Node, headings: bool) -> Option<usize> {
    let mut count = 0;
    for c in &n.children {
        if c.kind == "text" {
            continue;
        }
        match c.name.as_str() {
            "img" => count += 1,
            "a" | "span" | "b" | "strong" | "i" | "em" | "small" | "font" | "br" | "p" | "div"
            | "center" => count += cell_content(c, headings)?,
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" if headings => {
                count += cell_content(c, headings)?
            }
            _ => return None,
        }
    }
    Some(count)
}
/// Text a story cell may carry under its picture: a heading and a line or two.
const STORY_TEXT_LIMIT: usize = 240;
/// A row of two or three stories side by side, each a picture with its
/// heading and a short text (a newsletter's story row). A browser keeps
/// them as columns, so Original does; Reading mode reads them in turn.
fn story_row(n: &Node) -> bool {
    if n.name != "tr" {
        return false;
    }
    let mut stories = 0;
    for c in &n.children {
        if c.kind == "text" {
            continue;
        }
        if !matches!(c.name.as_str(), "td" | "th") {
            return false;
        }
        let text = decode(&text_of(c)).trim().chars().count();
        match cell_content(c, true) {
            Some(0) if text == 0 => {}
            Some(n) if n > 0 && text <= STORY_TEXT_LIMIT => stories += 1,
            _ => return false,
        }
    }
    (2..=3).contains(&stories)
}
/// A row of two or more pictures side by side, each with at most a short
/// caption (a product grid's row; blank spacer cells aside).
pub fn picture_row(n: &Node) -> bool {
    if n.name != "tr" {
        return false;
    }
    let mut pictures = 0;
    for c in &n.children {
        if c.kind == "text" {
            continue;
        }
        if !matches!(c.name.as_str(), "td" | "th") {
            return false;
        }
        match picture_content(c) {
            Some(0) if decode(&text_of(c)).trim().is_empty() => {}
            Some(n) if n > 0 && decode(&text_of(c)).trim().chars().count() <= 80 => pictures += 1,
            _ => return false,
        }
    }
    pictures >= 2
}
fn text_of(n: &Node) -> String {
    if n.kind == "text" {
        n.text.clone()
    } else {
        n.children.iter().map(text_of).collect()
    }
}
/// A picture row keeps its columns as a one-row table, its cells as sent.
fn as_picture_table(n: &mut Node) {
    let mut row = Node::element("tr");
    row.children = std::mem::take(&mut n.children)
        .into_iter()
        .filter(|c| c.kind != "text")
        .collect();
    *n = Node::element("table");
    n.children = vec![row];
}
fn painted(n: &Node) -> bool {
    !n.attr("bgcolor").is_empty()
        || declarations(n.attr("style"))
            .iter()
            .any(|(k, _)| k == "background" || k == "background-color")
}
/// A one-cell table whose cell is painted (a button, a badge): the painted
/// box is the table's, as wide as the table and no wider, so the cell takes
/// the table's width and is marked as a table when it becomes a block.
fn painted_button(table: &mut Node) {
    let mut r = vec![];
    rows(table, &mut r);
    let one_cell = r.len() == 1
        && r[0]
            .children
            .iter()
            .filter(|c| matches!(c.name.as_str(), "td" | "th"))
            .count()
            == 1;
    if !one_cell || painted(table) {
        return;
    }
    let width = table.attr("width").to_owned();
    fn cell(n: &mut Node) -> Option<&mut Node> {
        for c in &mut n.children {
            if c.kind == "text" || c.name == "table" {
                continue;
            }
            if matches!(c.name.as_str(), "td" | "th") {
                return Some(c);
            }
            if let Some(found) = cell(c) {
                return Some(found);
            }
        }
        None
    }
    if let Some(c) = cell(table).filter(|c| painted(c)) {
        c.set("data-table", "");
        if !width.is_empty() && !c.has("width") {
            c.set("width", &width)
        }
    }
}
fn flatten_parts(n: &mut Node, centring: bool) {
    for c in &mut n.children {
        if c.kind == "text" || c.name == "table" {
            continue;
        }
        if picture_row(c) || (centring && story_row(c)) {
            as_picture_table(c);
            continue;
        }
        if centred_picture(c) {
            as_centred_table(c);
            continue;
        }
        flatten_parts(c, centring);
        if table_part(&c.name) {
            as_block(c, centring)
        }
    }
}
fn flatten_tables(n: &mut Node, limit: usize, depth: usize, centring: bool) {
    for c in &mut n.children {
        if c.kind == "text" {
            continue;
        }
        if c.name != "table" {
            flatten_tables(c, limit, depth, centring);
            continue;
        }
        let keep = depth < limit && grid(c);
        flatten_tables(c, limit, depth + usize::from(keep), centring);
        if !keep {
            painted_button(c);
            flatten_parts(c, centring);
            as_block(c, centring)
        }
    }
}
fn collapse(n: &mut Node) {
    let mut kept = vec![];
    for mut c in std::mem::take(&mut n.children) {
        collapse(&mut c);
        if c.attrs.is_empty() {
            if matches!(c.name.as_str(), "span" | "font" | "small" | "big") {
                kept.extend(c.children);
                continue;
            }
            if matches!(
                c.name.as_str(),
                "div" | "section" | "article" | "aside" | "header" | "footer" | "main" | "nav"
            ) {
                let meaningful: Vec<_> = c
                    .children
                    .iter()
                    .enumerate()
                    .filter(|(_, v)| v.kind != "text" || !v.text.trim().is_empty())
                    .collect();
                if meaningful.len() == 1 && block(&meaningful[0].1.name) {
                    let index = meaningful[0].0;
                    kept.push(c.children.remove(index));
                    continue;
                }
            }
        }
        kept.push(c)
    }
    n.children = kept
}
fn colour_attr(n: &str) -> bool {
    matches!(n, "bgcolor" | "bordercolor" | "color")
}
fn colour_style(n: &str) -> bool {
    matches!(
        n,
        "color" | "background" | "background-color" | "border-color" | "outline-color"
    )
}
fn resource(n: &str) -> bool {
    matches!(
        n,
        "background"
            | "srcset"
            | "lowsrc"
            | "dynsrc"
            | "poster"
            | "data"
            | "codebase"
            | "usemap"
            | "ping"
            | "formaction"
            | "longdesc"
            | "profile"
            | "manifest"
            | "archive"
            | "cite"
    )
}
fn clean_attrs(n: &mut Node, keep: Keep, styles: Vec<(String, String)>) {
    let colors = keep.colors;
    let uncentre = !keep.centring && !matches!(n.name.as_str(), "td" | "th");
    let mut seen = HashSet::new();
    let is_img = n.name == "img";
    let is_link = n.name == "a";
    n.attrs.retain(|a| {
        re!(r"^[a-z_:][a-z0-9_.:-]*$").is_match(&a.name)
            && !resource(&a.name)
            && !(a.name.ends_with(":href") || (a.name == "href" && !is_link))
            && !(a.name == "src" && !is_img)
            && !(colour_attr(&a.name) && !colors)
            && !(uncentre
                && a.name == "align"
                && re!(r"(?i)^center\b").is_match(a.value.as_deref().unwrap_or("")))
            && !re!(r"^on[a-z]+$").is_match(&a.name)
            && !(a.name == "href" && !safe_href(a.value.as_deref().unwrap_or("")))
            && seen.insert(a.name.clone())
    });
    if n.has("style") {
        let kept = styles
            .into_iter()
            .filter(|(k, v)| {
                !(!colors && colour_style(k))
                    && !(uncentre && k == "text-align" && re!(r"(?i)^center\b").is_match(v))
                    && !v.to_ascii_lowercase().contains("url")
                    && !v.contains('\\')
            })
            .collect::<Vec<_>>();
        set_style(n, &kept)
    }
}
fn bounded_option(options: &Value, key: &str, default: usize, cap: usize) -> usize {
    let Some(value) = options.get(key) else {
        return default;
    };
    let numeric = match value {
        Value::Null => 0.0,
        Value::Bool(value) => {
            if *value {
                1.0
            } else {
                0.0
            }
        }
        Value::String(value) => value.trim().parse().unwrap_or(0.0),
        value => value.as_f64().unwrap_or(0.0),
    };
    numeric.floor().max(0.0).min(cap as f64) as usize
}
pub(super) struct Images<'a> {
    options: &'a Value,
    pub kept: usize,
    pub blocked: usize,
    loadable: usize,
    sources: Vec<String>,
    pub limit: usize,
    admitted: usize,
    embedded_bytes: usize,
}
impl<'a> Images<'a> {
    pub fn new(options: &'a Value) -> Self {
        Self {
            options,
            kept: 0,
            blocked: 0,
            loadable: 0,
            sources: vec![],
            limit: bounded_option(options, "maxImages", 24, 256),
            admitted: 0,
            embedded_bytes: 0,
        }
    }
    pub fn prepared(&self, source: &str) -> String {
        self.options
            .get("remoteImageData")
            .and_then(|m| m.get(source))
            .and_then(Value::as_str)
            .filter(|s| raster(s))
            .unwrap_or("")
            .into()
    }
    /// What an inline source draws as: sender-embedded raster data as it is,
    /// a `cid:` reference as the message's own part prepared at open, or
    /// nothing. Qt has no `cid:` scheme, so an unresolved one never reaches it.
    pub fn embedded(&self, source: &str) -> String {
        let url = source.trim();
        if raster(url) {
            return url.into();
        }
        if !url
            .get(..4)
            .is_some_and(|head| head.eq_ignore_ascii_case("cid:"))
        {
            return String::new();
        }
        // Without a message to resolve against (a lone fragment, such as a
        // signature being cleaned) the reference stays what it was.
        let Some(parts) = self
            .options
            .get("inlineImageData")
            .filter(|m| m.is_object())
        else {
            return source.into();
        };
        Some(parts)
            .and_then(|m| m.get(crate::message::content::content_id(url)))
            .and_then(Value::as_str)
            .filter(|s| raster(s))
            .unwrap_or("")
            .into()
    }
    pub fn allowed(&self) -> bool {
        self.options.get("allowRemoteImages") == Some(&Value::Bool(true))
    }
    // Count every rendered image, including CID and sender-embedded data. The
    // markup length budget no longer counts base64, so it must have its own
    // shared budget before either reader hands those bytes to Qt.
    fn admit(&mut self, source: &str) -> bool {
        const MAX_EMBEDDED_BYTES: usize = 16 * 1024 * 1024;
        let bytes = if source
            .get(..5)
            .is_some_and(|head| head.eq_ignore_ascii_case("data:"))
        {
            source.len()
        } else {
            0
        };
        if self.admitted >= self.limit || bytes > MAX_EMBEDDED_BYTES - self.embedded_bytes {
            self.blocked += 1;
            return false;
        }
        self.admitted += 1;
        self.embedded_bytes += bytes;
        true
    }
    fn keep(&mut self, n: &mut Node) -> bool {
        if !n.has("src") {
            return true;
        }
        let source = n.attr("src").to_owned();
        match image_kind(&source) {
            "inline" => {
                let rendered = self.embedded(&source);
                if rendered.is_empty() || !self.admit(&rendered) {
                    return false;
                }
                if rendered != source {
                    n.set("src", &rendered);
                }
                true
            }
            "none" => true,
            "remote" => {
                if tracking(n) {
                    self.blocked += 1;
                    return false;
                }
                if self.loadable < self.limit {
                    self.loadable += 1
                }
                let prepared = self.prepared(&source);
                if !self.allowed() || prepared.is_empty() {
                    self.blocked += 1;
                    return false;
                }
                if !self.admit(&prepared) {
                    return false;
                }
                n.set("src", &prepared);
                self.kept += 1;
                true
            }
            _ => false,
        }
    }
}
/// What of the sender's look the sanitized document keeps.
#[derive(Clone, Copy)]
struct Keep {
    /// Colours and backgrounds (`keepColors`).
    colors: bool,
    /// Centring of blocks; cells always keep theirs. Off only for the
    /// migration oracle (`dropCentring`), which predates it.
    centring: bool,
}
fn clean(n: &mut Node, images: &mut Images<'_>, keep: Keep) {
    let mut kept = vec![];
    for mut c in std::mem::take(&mut n.children) {
        if c.kind == "text" {
            kept.push(c);
            continue;
        }
        if dropped(&c.name) {
            continue;
        }
        if c.name == "center" {
            // A `<center>` centres what it holds, as `align="center"` does.
            c.name = "div".into();
            if keep.centring && !c.has("align") {
                c.set("align", "center")
            }
        }
        let styles = declarations(c.attr("style"));
        if !tree::void(&c.name) && hidden(&styles) {
            continue;
        }
        if c.name == "img" && images.sources.len() < images.limit {
            let source = c.attr("src");
            if image_kind(source) == "remote"
                && !tracking(&c)
                && !images.sources.iter().any(|s| s == source)
            {
                images.sources.push(source.into())
            }
        }
        for (key, value) in &styles {
            if c.name == "img"
                && matches!(key.as_str(), "width" | "height")
                && !c.has(key)
                && let Some(caps) = re!(r"(?i)^(\d+(?:\.\d+)?)px$").captures(value)
            {
                c.set(key, &caps[1])
            }
            if key == "direction"
                && !c.has("dir")
                && matches!(value.trim().to_ascii_lowercase().as_str(), "ltr" | "rtl")
            {
                c.set("dir", &value.trim().to_ascii_lowercase())
            }
        }
        clean_attrs(&mut c, keep, styles);
        if c.name == "img" && !images.keep(&mut c) {
            continue;
        }
        clean(&mut c, images, keep);
        if c.children.iter().any(|c| c.name == "img") {
            let styles = declarations(c.attr("style"))
                .into_iter()
                .filter(|(n, v)| {
                    !matches!(n.as_str(), "line-height" | "font-size")
                        || !re!(r"(?i)^0(?:\.0+)?(?:px|pt|%|em|rem)?$").is_match(v)
                })
                .collect::<Vec<_>>();
            set_style(&mut c, &styles)
        }
        kept.push(c)
    }
    n.children = kept
}
pub fn measure(n: &Node, html: &str) -> Value {
    fn walk(
        n: &Node,
        depth: usize,
        tags: &mut usize,
        images: &mut usize,
        tables: &mut usize,
    ) -> usize {
        let mut deepest = depth;
        for c in &n.children {
            if c.kind == "text" {
                continue;
            }
            *tags += 1;
            if c.name == "img" {
                *images += 1
            }
            let d = depth + usize::from(c.name == "table");
            if c.name == "table" {
                *tables += 1
            }
            deepest = deepest.max(walk(c, d, tags, images, tables))
        }
        deepest
    }
    let (mut tags, mut images, mut tables) = (0, 0, 0);
    let depth = walk(n, 0, &mut tags, &mut images, &mut tables);
    json!({"length":html.encode_utf16().count(),"tags":tags,"images":images,"tables":tables,"tableDepth":depth})
}
pub fn too_heavy(size: &Value) -> bool {
    size["length"].as_u64().unwrap_or(0) > 120000
        || size["tags"].as_u64().unwrap_or(0) > 2500
        || size["tables"].as_u64().unwrap_or(0) > 60
        || size["tableDepth"].as_u64().unwrap_or(0) > 4
}
// The length bounds the markup Qt has to lay out. The bytes of a picture
// carried as a data URI are not markup, and counting them turned a small
// message into the plain-text refusal the moment its pictures loaded.
pub fn too_heavy_to_draw(n: &Node, size: &Value) -> bool {
    fn embedded(n: &Node) -> u64 {
        n.children
            .iter()
            .filter(|c| c.kind != "text")
            .map(|c| {
                let source = c.attr("src");
                let own = if c.name == "img"
                    && source
                        .get(..5)
                        .is_some_and(|head| head.eq_ignore_ascii_case("data:"))
                {
                    source.encode_utf16().count() as u64
                } else {
                    0
                };
                own + embedded(c)
            })
            .sum()
    }
    let mut drawn = size.clone();
    drawn["length"] = json!(
        size["length"]
            .as_u64()
            .unwrap_or(0)
            .saturating_sub(embedded(n))
    );
    too_heavy(&drawn)
}
pub fn read_plain(n: &Node) -> Value {
    fn walk(n: &Node, text: &mut String, images: &mut Vec<String>) {
        for c in &n.children {
            if c.kind == "text" {
                if !c.raw {
                    text.push_str(&decode(&source_space(&c.text)))
                }
                continue;
            }
            if dropped(&c.name) {
                continue;
            }
            if c.name == "img" {
                if tracking(c) {
                    continue;
                }
                images.push(c.attr("src").into());
                text.push_str(&format!("[image {}]", images.len()));
                continue;
            }
            if c.name == "br" {
                text.push('\n');
                continue;
            }
            if c.name == "li" {
                text.push_str("• ")
            }
            walk(c, text, images);
            if block(&c.name) || matches!(c.name.as_str(), "td" | "th") {
                text.push('\n')
            }
        }
    }
    let mut text = String::new();
    let mut images = vec![];
    walk(n, &mut text, &mut images);
    let text = re!(r"[^\S\n]+\n").replace_all(&text, "\n");
    let text = re!(r"\n[^\S\n]+").replace_all(&text, "\n");
    let text = re!(r"\n{3,}").replace_all(&text, "\n\n");
    json!({"text":text.trim(),"images":images,"bodyDirection":crate::message::direction::resolve_body(text.trim(),crate::message::direction::AUTO)})
}
pub fn to_text(s: &str) -> Result<String, &'static str> {
    Ok(read_plain(&parse(s)?)["text"].as_str().unwrap_or("").into())
}
pub fn sanitize(source: &str, options: &Value) -> Result<Value, &'static str> {
    let mut root = parse(source)?;
    let plain = if options["withPlainText"] == true {
        let mut plain = read_plain(&root);
        // A plain-text marker opens its picture from this list, and a `cid:`
        // there is a part only this side can read. Bounded on its own so the
        // markers cannot repeat one large picture past the reader response.
        let images = Images::new(options);
        let mut left: usize = 8 * 1024 * 1024;
        if let Some(list) = plain["images"].as_array_mut() {
            for value in list.iter_mut() {
                let source = value.as_str().unwrap_or("");
                if !source
                    .trim()
                    .get(..4)
                    .is_some_and(|h| h.eq_ignore_ascii_case("cid:"))
                {
                    continue;
                }
                let rendered = images.embedded(source);
                if raster(&rendered) && rendered.len() <= left {
                    left -= rendered.len();
                    *value = Value::String(rendered);
                }
            }
        }
        plain
    } else {
        Value::Null
    };
    let reader = if options["withReader"] == true {
        reader::render(&root, options)?
    } else {
        Value::Null
    };
    let mut images = Images::new(options);
    let keep = Keep {
        colors: options["keepColors"] == true,
        centring: options["dropCentring"] != true,
    };
    clean(&mut root, &mut images, keep);
    if options["keepTables"] != true {
        flatten_tables(
            &mut root,
            bounded_option(options, "keepTableDepth", 2, 128),
            0,
            keep.centring,
        )
    }
    collapse(&mut root);
    let html = serialize(&root)?;
    let size = measure(&root, &html);
    let heavy = too_heavy_to_draw(&root, &size);
    Ok(
        json!({"html":html,"blockedImages":images.blocked,"images":images.kept,"remoteImages":images.loadable,"remoteImageSources":images.sources,"complexity":size,"tooHeavy":heavy,"plainText":plain,"reader":reader,"document":root}),
    )
}
pub fn request(params: &Value) -> Result<Value, &'static str> {
    let source = params["html"].as_str().ok_or("invalid_params")?;
    sanitize(source, params.get("options").unwrap_or(&Value::Null))
}
