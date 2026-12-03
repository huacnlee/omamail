// The client half of the message HTML boundary: what may be fetched, what may
// be opened, what TextView is handed. Cases ported from
// omarchy/ui/tests/test_html.js and test_images.js, plus the serializer's own.
import { expect, test } from "nsh/test";
import * as html from "./html";
import type { HtmlNode } from "./html";

const tinyPng = "data:image/png;base64,iVBORw0KGgo=";
const disguisedSvg = "data:image/png;base64," + btoa(
  "<svg xmlns=\"http://www.w3.org/2000/svg\"><image href=\"http://127.0.0.1/private\"/></svg>",
);

function el(name: string, attrs: Record<string, string> = {}, ...children: (HtmlNode | string)[]): HtmlNode {
  return {
    type: "element",
    name,
    attrs: Object.keys(attrs).map((key) => ({ name: key, value: attrs[key] })),
    children: children.map((child) => (typeof child === "string" ? { type: "text", text: child } : child)),
  };
}

function root(...children: HtmlNode[]): HtmlNode {
  return { type: "root", children };
}

test("nothing on this machine or its network is a link or an image", () => {
  const localSources = [
    "http://127.0.0.1:8080/x.png",
    "http://localhost/x.png",
    "http://[::1]/x.png",
    "http://10.0.0.1/x.png",
    "http://192.168.1.1/x.png",
    "http://172.16.4.4/x.png",
    "http://169.254.169.254/latest/meta-data",
    "http://router/x.png",
    "http://printer.local/x.png",
    "http://2130706433/x.png",
    "http://0177.0.0.1/x.png",
    "http://0x7f000001/x.png",
    "http://cdn.example.com@127.0.0.1/x.png",
    "https://127.0.0.1&amp;#64;good.example.com/x.png",
  ];
  for (const source of localSources) {
    expect(html.externallyOpenableHttpUrl(source)).toBe("");
    expect(html.imageSourceKind(source)).not.toBe("remote");
    expect(html.linkTarget(source)).toBe("");
  }
  expect(html.externallyOpenableHttpUrl("https://meet.google.com/abc-defg-hij")).toBe("https://meet.google.com/abc-defg-hij");
  expect(html.externallyOpenableHttpUrl("javascript:alert(1)")).toBe("");
  expect(html.externallyOpenableHttpUrl("file:///etc/passwd")).toBe("");
  expect(html.externallyOpenableHttpUrl("https://example.com/a b")).toBe("");
  expect(html.imageSourceKind("https://cdn.example.com/a.png")).toBe("remote");
  expect(html.imageSourceKind("//cdn.example.com/a.png")).toBe("remote");
  expect(html.imageSourceKind("cid:logo")).toBe("inline");
  expect(html.imageSourceKind("logo.png")).toBe("local");
  expect(html.imageSourceKind("file:///etc/hostname")).toBe("unsafe");
  expect(html.imageSourceKind("data:image/svg+xml;base64,AAA")).toBe("unsafe");
  expect(html.imageSourceKind("&#104;ttps://cdn.example.com/a.png")).toBe("remote");
});

test("only raster bytes already here are pictures", () => {
  expect(html.isRasterDataImage(tinyPng)).toBe(true);
  expect(html.isRasterDataImage("data:image/svg+xml;base64,AAA")).toBe(false);
  expect(html.isRasterDataImage(disguisedSvg)).toBe(false);
  expect(html.isRasterDataImage("https://cdn.example.com/a.png")).toBe(false);
  expect(html.isRasterDataImage("cid:logo")).toBe(false);
  expect(html.isRasterDataImage("")).toBe(false);
  for (const invalid of [
    "data:image/png;base64,iVBORw0KGgo",
    "data:image/png;base64,iVBORw0KGgo===",
    "data:image/png;base64,iVBORw0KGgo=tail",
    "data:image/jpeg;base64,iVBORw0KGgo=",
    "data:image/png;base64,iVBORw0KGgp=",
  ]) expect(html.isRasterDataImage(invalid)).toBe(false);
});

test("links are mailto or public http(s), checked as decoded", () => {
  expect(html.linkTarget("mailto:jane@example.com")).toBe("mailto:jane@example.com");
  expect(html.linkTarget("https://example.com/a?b=1&amp;c=2")).toBe("https://example.com/a?b=1&c=2");
  expect(html.linkTarget("javascript:alert(1)")).toBe("");
  expect(html.linkTarget("&#106;avascript:alert(1)")).toBe("");
  expect(html.linkTarget("omarchy-image:1")).toBe("");
  expect(html.linkTarget("tel:+15551234")).toBe("");
});

test("the serializer keeps structure and drops every value it does not name", () => {
  const tree = root(
    el("div", { style: "background:url(https://t.example.com/p.gif)", class: "x", id: "y" },
      el("p", { onclick: "steal()", align: "center" }, "Hello ", el("b", {}, "you")),
      el("script", {}, "alert(1)"),
      el("style", {}, "p{}"),
      el("iframe", { src: "https://evil.example.com" }, "inside"),
      el("a", { href: "javascript:alert(1)" }, "no link"),
      el("a", { href: "https://example.com/x" }, "link"),
      el("font", { color: "red" }, "plain"),
    ),
  );
  const out = html.toHtml(tree);
  // Centring is the one value that leaves, as a checked box around the paragraph.
  expect(out).toBe(
    "<div><div><omamail-box align=\"center\"><p>Hello <b>you</b></p></omamail-box></div>no link<a href=\"https://example.com/x\">link</a>plain</div>",
  );
});

test("text cannot become markup on the way out", () => {
  const tree = root(el("p", {}, "<img src=x onerror=alert(1)>", " & ", "&pound;4.00"));
  expect(html.toHtml(tree)).toBe("<p>&lt;img src=x onerror=alert(1)&gt; &amp; &pound;4.00</p>");
  // A raw-text node is a <style>'s content, never prose.
  expect(html.toHtml(root({ type: "text", text: "p{color:red}", raw: true }))).toBe("");
});

test("pictures: only data, numbered as documentImages numbers them", () => {
  const tree = root(
    el("p", {},
      el("img", { src: tinyPng, alt: "Logo", width: "120", height: "40" }),
      el("img", { src: "https://cdn.example.com/a.png", alt: "Remote" }),
      el("img", { src: disguisedSvg }),
      el("img", { src: tinyPng, width: "1", height: "1" }),
      el("a", { href: "https://example.com" }, el("img", { src: tinyPng })),
    ),
  );
  const out = html.toHtml(tree, { linkImages: true });
  expect(out).toContain("<a href=\"omarchy-image:1\"><img src=\"" + tinyPng + "\" alt=\"Logo\" width=\"120\" height=\"40\"></a>");
  expect(out).not.toContain("cdn.example.com");
  expect(out).toContain("Remote");
  expect(out).not.toContain(disguisedSvg);
  // Anchors do not nest: a picture in the sender's link keeps the link.
  expect(out).toContain("<a href=\"https://example.com\"><img src=\"" + tinyPng + "\"></a>");
  expect(out).not.toContain("omarchy-image:3");
  // A forged image link is the sender's, and it is not a link we draw.
  const forged = html.toHtml(root(el("a", { href: "omarchy-image:2" }, "click")), { linkImages: true });
  expect(forged).toBe("click");
  // The same walk, the same numbers: the logo, then the linked picture.
  expect(html.documentImages(tree)).toEqual([tinyPng, tinyPng]);
  expect(html.toHtml(tree)).not.toContain("omarchy-image:");
});

test("reading borrows each picture's alt from the sender's document", () => {
  const otherPng = "data:image/png;base64,iVBORw0KGgoAAAA=";
  // What the backend sends: the sanitized document keeps alt, the reading
  // document (core/src/message/html/reader.rs) is rebuilt without it.
  const sender = root(el("p", {}, el("img", { src: tinyPng, alt: "Product &amp; price" }), el("img", { src: otherPng })));
  const reading = root(el("p", {}, el("img", { src: tinyPng, width: "180" })), el("p", {}, el("img", { src: otherPng })));
  const alts = html.imageAlts(sender);
  expect(alts.get(tinyPng)).toBe("Product & price");
  expect(alts.has(otherPng)).toBe(false);
  const out = html.toHtml(reading, { alts });
  expect(out).toContain("<img src=\"" + tinyPng + "\" alt=\"Product &amp; price\" width=\"180\">");
  expect(out).toContain("<img src=\"" + otherPng + "\">");
  // A picture's own alt wins over a borrowed one.
  expect(html.toHtml(root(el("img", { src: tinyPng, alt: "Own" })), { alts })).toContain("alt=\"Own\"");
});

test("plain text: markers and addresses become links, nothing becomes markup", () => {
  const doc = html.plainDocument("Hi\n[image 1]  spaced\n<b>not bold</b>\n\nSee https://example.com/a. and http://127.0.0.1/x");
  expect(doc.blocks.length).toBe(2);
  const first = doc.blocks[0];
  expect(first.type).toBe("paragraph");
  if (first.type !== "paragraph") return;
  expect(first.content[0]).toEqual({ type: "text", text: "Hi" });
  expect(first.content[1]).toEqual({ type: "break" });
  expect(first.content[2]).toEqual({ type: "link", url: "omarchy-image:1", content: [{ type: "text", text: "[image 1]" }] });
  expect(first.content[3]).toEqual({ type: "text", text: "  spaced" });
  expect(first.content[5]).toEqual({ type: "text", text: "<b>not bold</b>" });
  const second = doc.blocks[1];
  if (second.type !== "paragraph") return;
  expect(second.content[1]).toEqual({ type: "link", url: "https://example.com/a", content: [{ type: "text", text: "https://example.com/a" }] });
  expect(JSON.stringify(second.content)).not.toContain("\"url\":\"http://127.0.0.1");
  const noLinks = html.plainDocument("[image 2]", false);
  expect(noLinks.blocks[0]).toEqual({ type: "paragraph", content: [{ type: "text", text: "[image 2]" }] });
});

test("readable text drops what draws nothing", () => {
  const padded = "Lead sentence.\n\n͏ ­͏  ­͏\n ­͏\n\nBody.";
  expect(html.readableText(padded)).toBe("Lead sentence.\n\nBody.");
  expect(html.readableText("a\n\nb")).toBe("a\n\nb");
  expect(html.readableText("a\n\n\n\n\nb")).toBe("a\n\nb");
  expect(html.readableText("a\n  b")).toBe("a\n  b");
  expect(html.readableText("Name  Jane")).toBe("Name  Jane");
  expect(html.readableText("un​subscribe")).toBe("unsubscribe");
  expect(html.readableText(null)).toBe("");
});

test("image links", () => {
  expect(html.imageLinkIndex("omarchy-image:3")).toBe(3);
  expect(html.imageLinkIndex("https://example.com")).toBe(0);
  expect(html.imageLinkIndex("omarchy-image:0")).toBe(0);
  expect(html.imageLinkIndex("")).toBe(0);
});

test("which mode is on", () => {
  const full = { html: true, reader: true };
  expect(html.resolveBodyMode("reader", full)).toBe("reader");
  expect(html.resolveBodyMode("original", full)).toBe("original");
  expect(html.resolveBodyMode("plain", full)).toBe("plain");
  expect(html.resolveBodyMode("nonsense", full)).toBe("reader");
  for (const wanted of ["reader", "original", "plain"]) {
    expect(html.resolveBodyMode(wanted, { html: false })).toBe("plain");
    expect(html.bodyModeRefused(wanted, { html: false })).toBe(false);
  }
  expect(html.resolveBodyMode("reader", { html: true, reader: false })).toBe("original");
  expect(html.bodyModeEmptied("reader", { html: true, reader: false })).toBe(true);
  expect(html.bodyModeEmptied("original", { html: true, reader: false })).toBe(false);
  const heavy = { html: true, reader: true, readerHeavy: true, originalHeavy: true };
  expect(html.resolveBodyMode("reader", heavy)).toBe("plain");
  expect(html.bodyModeRefused("reader", heavy)).toBe(true);
  expect(html.resolveBodyMode("reader", { forced: true, ...heavy })).toBe("reader");
  expect(html.bodyModeRefused("reader", { forced: true, ...heavy })).toBe(false);
  expect(html.resolveBodyMode("reader", { html: true, reader: true, originalHeavy: true })).toBe("reader");
  expect(html.resolveBodyMode("original", { html: true, reader: true, originalHeavy: true })).toBe("plain");
  expect(html.bodyModeRefused("plain", heavy)).toBe(false);
  expect(html.bodyModeOf(undefined, "plain")).toBe("plain");
  expect(html.bodyModeOf("original", "plain")).toBe("original");
  expect(html.bodyModeOf("", undefined)).toBe("reader");
  expect(html.bodyModeOf(null, "nonsense")).toBe("reader");
});

test("the measure", () => {
  expect(html.readingColumnWidth(1200, 640)).toBe(640);
  expect(html.readingColumnWidth(600, 800)).toBe(600);
  expect(html.readingColumnOffset(1200, 640)).toBe(280);
  expect(html.readingColumnWidth(380, 640)).toBe(380);
  expect(html.readingColumnOffset(380, 380)).toBe(0);
  expect(html.readingColumnWidth(700, 0)).toBe(700);
  expect(html.readingColumnWidth(0, 0)).toBe(80);
  expect(html.readingColumnOffset(0, 80)).toBe(0);
});

test("a layout table leaves as its cells, each a block, nested tables too", () => {
  const notification = root(
    el("table", { role: "presentation" }, el("tbody", {}, el("tr", {}, el("td", { style: "font-size:11px" },
      el("table", {}, el("tr", {},
        el("td", {}, el("p", {}, "A key was added.")),
      ), el("tr", {},
        el("td", {}, "Bare cell text"),
        el("td", {}, " "),
      )),
    )))),
  );
  const out = html.toHtml(notification);
  expect(out).toBe("<div><div><p>A key was added.</p></div><div>Bare cell text</div></div>");
  expect(out.includes("<table")).toBe(false);
  expect(out.includes("style")).toBe(false);
});

test("a table with a header row, or a grid of numbers, stays a table", () => {
  const headed = el("table", {}, el("tr", {}, el("th", {}, "Plan"), el("th", {}, "Seats")), el("tr", {}, el("td", {}, "Team"), el("td", {}, "5")));
  expect(html.isDataTable(headed)).toBe(true);
  expect(html.toHtml(root(headed)).startsWith("<table><tr><th>Plan</th>")).toBe(true);
  const grid = el("table", {}, el("tbody", {},
    el("tr", {}, el("td", {}, "Q1"), el("td", {}, "$1,200"), el("td", {}, "12%")),
    el("tr", {}, el("td", {}, "Q2"), el("td", {}, "$1,350"), el("td", {}, "−3%")),
  ));
  expect(html.isDataTable(grid)).toBe(true);
  expect(html.isDataTable(el("table", {}, el("caption", {}, "Totals"), el("tr", {}, el("td", {}, "a"))))).toBe(true);
});

test("one-column, prose and presentation tables are layout", () => {
  expect(html.isDataTable(el("table", {}, el("tr", {}, el("td", {}, "only one"))))).toBe(false);
  const prose = el("table", {}, el("tr", {}, el("td", {}, "Hello there"), el("td", {}, "Welcome back")), el("tr", {}, el("td", {}, "More words"), el("td", {}, "Even more")));
  expect(html.isDataTable(prose)).toBe(false);
  const boxed = el("table", {}, el("tr", {}, el("td", {}, el("p", {}, "1")), el("td", {}, "2")), el("tr", {}, el("td", {}, "3"), el("td", {}, "4")));
  expect(html.isDataTable(boxed)).toBe(false);
  const presented = el("table", { role: "presentation" }, el("tr", {}, el("th", {}, "Header-looking")));
  expect(html.isDataTable(presented)).toBe(false);
});

test("a layout cell holding only a picture keeps it, and a blank cell leaves nothing", () => {
  const out = html.toHtml(root(el("table", {}, el("tr", {}, el("td", {}, el("img", { src: tinyPng, alt: "Logo", width: "40" })), el("td", {}, "")))));
  expect(out).toBe('<div><img src="' + tinyPng + '" alt="Logo" width="40"></div>');
});

test("a row of captioned pictures keeps its columns and alignment, borderless", () => {
  const product = (name: string) => el("td", { align: "center" }, el("a", { href: "https://shop.example.com/" + name }, el("img", { src: tinyPng, alt: name, width: "160" })), el("br", {}), name);
  const out = html.toHtml(root(el("table", { role: "presentation" }, el("tr", {}, product("Lamp"), el("td", {}, ""), product("Chair")))));
  expect(out.startsWith('<table><tr><td align="center"><a href="https://shop.example.com/Lamp"><img')).toBe(true);
  expect(out.includes("<td></td>")).toBe(true);
  expect(out.endsWith("Chair</td></tr></table>")).toBe(true);
});

test("a lone centred picture is a centred box; a row with prose or nested tables reads as blocks", () => {
  const logo = el("table", {}, el("tr", {}, el("td", { style: "text-align: center" }, el("img", { src: tinyPng, alt: "Logo", width: "40" }))));
  expect(html.toHtml(root(logo))).toBe('<div><omamail-box align="center"><div><img src="' + tinyPng + '" alt="Logo" width="40"></div></omamail-box></div>');
  const long = "A long story paragraph that is far too long to be a caption under a product picture in a grid.";
  const story = el("table", {}, el("tr", {},
    el("td", {}, el("img", { src: tinyPng, alt: "a" }), long),
    el("td", {}, el("img", { src: tinyPng, alt: "b" }), el("table", {}, el("tr", {}, el("td", {}, "x")))),
  ));
  expect(html.toHtml(root(story)).startsWith("<div>")).toBe(true);
  const left = el("table", {}, el("tr", {}, el("td", {}, el("img", { src: tinyPng, alt: "Left" }))));
  expect(html.toHtml(root(left)).startsWith("<div>")).toBe(true);
});

test("raster bytes say their own size, so a picture with none given still has one", () => {
  // 60 x 30 PNG, 3 x 2 GIF, 5 x 7 baseline JPEG header, 4 x 3 BMP header.
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADwAAAAeCAIAAAD/+uoYAAAAQUlEQVR4nO3OAQ0AIADDsPs3DTI2wpIK6M72HH5QWowflBbjB6XF+EFpMX5QWowflBbjB6XF+EFpMX5QWowflBbjB6XF+EFpMX5QWowf/JK+tyQBYpVCpq0AAAAASUVORK5CYII=";
  expect(html.rasterSize(png)).toEqual({ width: 60, height: 30 });
  const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));
  const gif = [71, 73, 70, 56, 57, 97, 3, 0, 2, 0, 0, 0, 0];
  expect(html.rasterSize("data:image/gif;base64," + b64(gif))).toEqual({ width: 3, height: 2 });
  const jpeg = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 7, 0, 5, 1, 1, 0x11, 0, 0, 0];
  expect(html.rasterSize("data:image/jpeg;base64," + b64(jpeg))).toEqual({ width: 5, height: 7 });
  const bmp = [66, 77, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 40, 0, 0, 0, 4, 0, 0, 0, 0xfd, 0xff, 0xff, 0xff, 0, 0];
  expect(html.rasterSize("data:image/bmp;base64," + b64(bmp))).toEqual({ width: 4, height: 3 });
  expect(html.rasterSize("https://cdn.example.com/a.png")).toBeNull();
  expect(html.rasterSize("data:image/png;base64,iVBORw0KGgo=")).toBeNull();
});

test("html: bare web addresses in prose become links, anchors stay as sent", () => {
  const tree = root(
    el("p", {}, "See https://example.com/a?x=1&amp;y=2. Or http://10.0.0.1/x"),
    el("a", { href: "https://example.com/b" }, "https://example.com/c"),
  );
  const out = html.toHtml(tree);
  expect(out).toContain('<a href="https://example.com/a?x=1&amp;y=2">https://example.com/a?x=1&amp;y=2</a>.');
  // A private host is not a link here either.
  expect(out).toContain("Or http://10.0.0.1/x");
  expect(out).not.toContain('href="http://10.0.0.1');
  // No anchor inside an anchor.
  expect(out).toContain('<a href="https://example.com/b">https://example.com/c</a>');
});

test("the sender's backgrounds and centring leave as boxes with checked values only", () => {
  // As the sanitizer leaves a painted 640 wide card: a flattened table, centred.
  const button = el("div", { bgcolor: "#e74c3c", style: "border-radius:4px;padding:12px 28px", "data-table": "" },
    el("a", { href: "https://shop.example.com/" }, "Shop"));
  const card = el("div", { bgcolor: "#FFF", align: "center", width: "640", "data-table": "" },
    el("div", { style: "background-color: rgb(29, 42, 68); padding: 24px; color: #ffffff", align: "center" }, "Winter Sale"),
    el("div", { align: "center" }, el("p", {}, "Up to 40% off"), button),
  );
  const out = html.toHtml(root(el("body", { bgcolor: "#1d2a44" }, card)));
  // The page: dark, white text on it.
  expect(out.startsWith('<div><omamail-box bg="#1d2a44" fg="#ffffff">')).toBe(true);
  // The card: white, placed in the middle at its width; dark text on it.
  expect(out.includes('<omamail-box bg="#ffffff" fg="#1a1a1a" place="center" width="640" table="">')).toBe(true);
  // The header: the sender's white on its navy, centred, padded.
  expect(out.includes('<omamail-box bg="#1d2a44" fg="#ffffff" align="center" padding="24 24 24 24"><div>Winter Sale</div></omamail-box></div><div><omamail-box align="center">')).toBe(true);
  // Centred text without a colour of its own: only its alignment changes.
  expect(out.includes('<omamail-box align="center"><div><p>Up to 40% off</p>')).toBe(true);
  // The button shrinks to its label in the middle of the centred text; as a
  // table, it starts its own text over from the attribute's centring.
  expect(out.includes('<omamail-box bg="#e74c3c" fg="#ffffff" align="left" place="center" padding="12 28 12 28" radius="4" table="">')).toBe(true);
});

test("a row of stories, each a picture with its heading and text, keeps its columns", () => {
  const story = (name: string) => el("td", { valign: "top" }, el("img", { src: tinyPng, alt: name, width: "280" }),
    el("h3", {}, name + " guide"), el("p", {}, "Five routes for short days."));
  const out = html.toHtml(root(el("table", {}, el("tr", {}, story("Winter"), story("Gear")))));
  expect(out.startsWith('<table><tr><td><img src="' + tinyPng + '" alt="Winter" width="280"><p><b>Winter guide</b></p>')).toBe(true);
  expect(out.endsWith("<p>Five routes for short days.</p></td></tr></table>")).toBe(true);
  // Four stories, or a story with a long article, read as blocks.
  const four = el("table", {}, el("tr", {}, story("A"), story("B"), story("C"), story("D")));
  expect(html.toHtml(root(four)).startsWith("<div>")).toBe(true);
  const article = el("td", {}, el("img", { src: tinyPng, alt: "x" }), el("p", {}, "word ".repeat(60)));
  expect(html.toHtml(root(el("table", {}, el("tr", {}, story("A"), article)))).startsWith("<div>")).toBe(true);
});

test("a card centred by an align attribute sits in the middle, its text back at the start", () => {
  // The newsletter: a page-wide grey table, a cell centring a 600 wide white card.
  const card = el("div", { bgcolor: "#ffffff", width: "600", "data-table": "" },
    el("div", { align: "center" }, "Logo"), el("h3", {}, "Winter trail guide"));
  const page = el("div", { bgcolor: "#eeeeee", width: "100%", "data-table": "" }, el("div", { align: "center" }, card));
  const out = html.toHtml(root(page));
  // The page fills the width (no table mark), so the card has room to be centred in.
  expect(out.startsWith('<div><omamail-box bg="#eeeeee" fg="#1a1a1a"><div>')).toBe(true);
  expect(out.includes('<omamail-box bg="#ffffff" align="left" place="center" width="600" table="">')).toBe(true);
  // Its own centred cell stays centred; the heading is at the start again, as Chrome draws it.
  expect(out.includes('<omamail-box align="center"><div>Logo</div></omamail-box></div><h3>Winter trail guide</h3>')).toBe(true);
  // `text-align` passes into a table, as CSS does: the card keeps it and is not placed.
  const styled = html.toHtml(root(el("div", { style: "text-align:center" }, el("div", { bgcolor: "#ffffff", width: "600", "data-table": "" }, "Hi"))));
  expect(styled.includes('<omamail-box bg="#ffffff" fg="#1a1a1a" width="600" table="">')).toBe(true);
});

test("a painted band in a centred card fills the card, as a block does", () => {
  const band = el("div", { bgcolor: "#1d2a44", align: "center", style: "padding:24px;color:#ffffff" }, "Winter Sale");
  const card = el("div", { bgcolor: "#ffffff", align: "center", width: "640", "data-table": "" }, band);
  const out = html.toHtml(root(el("center", {}, card)));
  expect(out.includes('<omamail-box bg="#1d2a44" fg="#ffffff" align="center" padding="24 24 24 24"><div>Winter Sale</div>')).toBe(true);
  expect(out.includes('place="center" padding="24')).toBe(false);
});

test("sender colours are checked: no url, no unreadable text, nothing inside a link or a data cell", () => {
  expect(html.cssColor("#abc")).toBe("#aabbcc");
  expect(html.cssColor("RGB(255, 0, 10)")).toBe("#ff000a");
  expect(html.cssColor("rgba(0,0,0,0)")).toBe("");
  expect(html.cssColor("url(https://tracker.example/x)")).toBe("");
  expect(html.cssColor("expression(alert(1))")).toBe("");
  expect(html.cssColor("WhiteSmoke")).toBe("#f5f5f5");
  // Grey on grey reads badly: dark text instead.
  expect(html.readableOn("#eeeeee", "#dddddd")).toBe("#1a1a1a");
  expect(html.readableOn("#eeeeee", "#333333")).toBe("#333333");
  const tracked = el("div", { style: "background:url(https://tracker.example/x) #fff" }, "Hi");
  expect(html.toHtml(root(tracked))).toBe('<div><omamail-box bg="#ffffff" fg="#1a1a1a"><div>Hi</div></omamail-box></div>');
  const linked = el("a", { href: "https://example.com/" }, el("div", { bgcolor: "#ff0000" }, "Go"));
  expect(html.toHtml(root(linked)).includes("omamail-box")).toBe(false);
  const data = el("table", {}, el("tr", {}, el("th", {}, "Item"), el("th", {}, "Price")),
    el("tr", {}, el("td", {}, el("p", { align: "center", bgcolor: "#ff0000" }, "Tea")), el("td", {}, "$3")));
  expect(html.toHtml(root(data)).includes("omamail-box")).toBe(false);
  // Text colours are only taken on a sender's background: on the theme's they are the theme's.
  expect(html.toHtml(root(el("p", { style: "color:#777777" }, "Footer")))).toBe("<p>Footer</p>");
});
