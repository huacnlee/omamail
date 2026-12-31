// The message body: one TextView, three documents. Reading is the message
// rebuilt in this app's type at a readable measure; Original is the sender's
// layout as the backend sanitised it and toHtml re-serialised it from an
// allowlist; Plain is the text, built here as blocks with no markup at all.
//
// The TextView never fetches: `renderImage` draws a picture only from raster
// bytes already here, links are only reported (`onLinkPress`), and what a link
// may be was decided by the serializer and is checked again where it opens.
import { computed, Image, Text, View } from "nsh";
import {
  TextView,
  type TextViewClasses,
  type TextViewCustomNode,
  type TextViewDocument,
  type TextViewImage,
  type TextViewRef,
  type TextViewStyles,
} from "../../ui";
import { Icon, TEXT, cx, scaled } from "../../ui";
import * as Html from "../../mail/message/html";
import { readerPrefs } from "./prefs";
import { reader } from "./store";

/** The body's type at zoom 1 and base 14 (points; Omarchy's default size). Like Qt's
 * `Style.font.body * zoom`, it follows both the base size and the zoom; zoom
 * changes only the body. */
export const BODY_SIZE = 15;
/** `<small>`, `<sup>` and `<sub>` against the body: 15 becomes 13. */
export const SMALL_RATIO = 0.87;
/** Reading's measure: about 70 characters of the body type. */
export const READING_CHARACTERS = 70;
/** The sender's layout and plain text share one wider limit. */
export const ORIGINAL_LIMIT = 800;

export function bodyFontSize(zoom: number, base: number = BODY_SIZE): number {
  return Math.max(7, Math.round(base * zoom));
}

/** The zoom as the reader's action bar shows it: "80%", "125%". */
export function zoomLabel(zoom: number): string {
  return Math.round(zoom * 100) + "%";
}

/** The reading column's width for a font size: ~0.52em per character. */
export function readingMeasure(fontSize: number): number {
  return Math.round(READING_CHARACTERS * 0.52 * fontSize);
}

export interface BodyProps {
  /** The width the pane gives the body, after its inset. */
  width: number;
  /** A link was pressed (an `omarchy-image:N` link is a picture: a plain
   * text marker, or a picture of the body pressed). */
  onLink: (url: string) => void;
  onSelection: (text: string) => void;
  onReply?: (mode: "reply" | "replyAll") => void;
  textRef?: (ref: TextViewRef) => void;
}

/**
 * The box a body picture is laid out in: the sender's width and height, a
 * missing one from the picture's own proportions, and the picture's own size
 * when the sender gave neither. Never no size: the native platforms draw an
 * image with no size at none. The width and the aspect ratio, not a fixed
 * height, so a picture narrowed to the column keeps its shape.
 *
 * A width wider than the column is narrowed to it here, not only by the
 * image's `maxWidth`: the layout takes a picture's height in a column from
 * its width before `maxWidth` narrows it (DioxusLabs/taffy#1398), so an 800
 * wide picture in a 545 column kept 600 of height, a gap under the picture.
 */
export function bodyImageBox(image: TextViewImage, column = 0): { width?: number; aspectRatio?: number } {
  const box = naturalImageBox(image);
  if (column > 0 && box.width !== undefined && box.width > column) box.width = Math.floor(column);
  return box;
}

function naturalImageBox(image: TextViewImage): { width?: number; aspectRatio?: number } {
  const natural = Html.rasterSize(image.src);
  const w = typeof image.width === "number" && image.width > 0 ? image.width : 0;
  const h = typeof image.height === "number" && image.height > 0 ? image.height : 0;
  if (w > 0 && h > 0) return { width: w, aspectRatio: w / h };
  if (!natural) return w > 0 ? { width: w } : {};
  const ratio = natural.width / natural.height;
  if (w > 0) return { width: w, aspectRatio: ratio };
  if (h > 0) return { width: Math.round(h * ratio), aspectRatio: ratio };
  return { width: natural.width, aspectRatio: ratio };
}

/** A picture the body may draw: raster bytes already here, nothing else. */
function BodyImage(props: { image: TextViewImage; column: number; align?: string }) {
  return (
    <If
      when={Html.isRasterDataImage(props.image.src)}
      else={
        <View class="flex-row items-center gap-1" accessibilityLabel={props.image.alt || "Image"}>
          <Icon name="image" size={12} class={TEXT.secondary} />
          <Text class={TEXT.caption}>{props.image.alt || "Image"}</Text>
        </View>
      }
    >
      <Image
        src={props.image.src}
        accessibilityLabel={props.image.alt || "Image"}
        style={{
          ...bodyImageBox(props.image, props.column),
          maxWidth: "100%",
          // A picture of its own line in a centred box sits in the middle, as text does.
          alignSelf: props.align === "center" ? "center" : props.align === "right" ? "flex-end" : undefined,
        }}
      />
    </If>
  );
}

/** The sender's boxes, which `toHtml` writes as `<omamail-box>`. */
const BOX_EXTENSIONS = [{ name: "box", tag: Html.BOX_TAG }];

/** What the body's text views share, nested boxes included. */
interface BodyText {
  classes: TextViewClasses;
  styles: TextViewStyles;
  column: number;
  /** The alignment around: what a picture of its own line follows. */
  align?: "left" | "center" | "right";
  onLink: (url: string) => void;
}

function points(value: string | undefined): number[] {
  return String(value ?? "")
    .split(" ")
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0);
}

/** A colour `toHtml` checked: `#rrggbb`, nothing else. */
function boxColor(value: string | undefined): string | undefined {
  return /^#[0-9a-f]{6}$/.test(String(value ?? "")) ? value : undefined;
}

/** The node's blocks: an element of its own line has blocks, one inside text only inline content. */
function boxDocument(node: TextViewCustomNode): TextViewDocument {
  if (node.children && node.children.length > 0) return { blocks: node.children };
  if (node.content && node.content.length > 0) return { blocks: [{ type: "paragraph", content: node.content }] };
  return { blocks: node.text ? [{ type: "paragraph", content: [{ type: "text", text: node.text }] }] : [] };
}

/**
 * A box of the sender's (`<omamail-box>`): its background, padding and
 * corners, its width, centred when the sender centred it, and its text in
 * the colour and alignment `toHtml` worked out, as a browser draws it.
 */
function BodyBox(props: { node: TextViewCustomNode; text: BodyText }) {
  const a = props.node.attributes ?? {};
  const bg = boxColor(a.bg);
  const fg = boxColor(a.fg);
  // A box names only what changes: colour and alignment pass on from the box around.
  const own: BodyText["align"] = a.align === "center" || a.align === "right" || a.align === "left" ? a.align : undefined;
  const align = own ?? props.text.align;
  const pad = points(a.padding);
  const width = points(a.width)[0] ?? 0;
  const radius = points(a.radius)[0] ?? 0;
  const place = a.place === "center" ? "center" : a.table !== undefined ? "flex-start" : "stretch";
  const textStyle = { ...(fg ? { color: fg } : {}), ...(own ? { textAlign: own } : {}) };
  const styles = computed<TextViewStyles>(() => {
    const s = props.text.styles;
    return {
      ...s,
      root: [s.root, textStyle],
      paragraph: [s.paragraph, textStyle],
      heading: [s.heading, textStyle],
      listItem: [s.listItem, textStyle],
      link: fg ? [s.link, { color: fg }] : s.link,
    };
  });
  // Read on use, not once: the body measures its column after the first
  // frame (80 until then), and the zoom changes the styles.
  const text: BodyText = {
    get classes() {
      return props.text.classes;
    },
    get styles() {
      return styles();
    },
    get column() {
      const around = props.text.column;
      return (width > 0 ? Math.min(width, around) : around) - (pad[1] ?? 0) - (pad[3] ?? 0);
    },
    align,
    get onLink() {
      return props.text.onLink;
    },
  };
  return (
    <View
      style={{
        backgroundColor: bg,
        paddingTop: pad[0] ?? 0,
        paddingRight: pad[1] ?? 0,
        paddingBottom: pad[2] ?? 0,
        paddingLeft: pad[3] ?? 0,
        borderRadius: radius,
        alignSelf: place,
        width: width > 0 ? width : undefined,
        maxWidth: "100%",
      }}
    >
      <BodyTextView document={boxDocument(props.node)} text={text} />
    </View>
  );
}

/** One text view of the body: the whole message, or a box of the sender's inside it. */
function BodyTextView(props: {
  html?: string;
  document?: TextViewDocument;
  text: BodyText;
  testID?: string;
  textRef?: (ref: TextViewRef) => void;
}) {
  return (
    <TextView
      testID={props.testID}
      html={props.html}
      document={props.document}
      selectable
      links="report"
      classes={props.text.classes}
      styles={props.text.styles}
      extensions={BOX_EXTENSIONS}
      renderCustom={(node) => <BodyBox node={node} text={props.text} />}
      renderImage={(image) => <BodyImage image={image} column={props.text.column} align={props.text.align} />}
      onLinkPress={(e) => props.text.onLink(e.url)}
      onImagePress={(e) => {
        // Numbered as the viewer numbers the body's pictures.
        const at = reader.shownImages().indexOf(e.image.src);
        if (at >= 0) props.text.onLink(Html.imageLink(at + 1));
      }}
      ref={(ref) => props.textRef?.(ref)}
    />
  );
}

export function Body(props: BodyProps) {
  const size = computed(() => bodyFontSize(readerPrefs.zoom(), scaled(BODY_SIZE)));
  const direction = computed<"auto" | "ltr" | "rtl">(() => {
    const d = String(reader.body().bodyDirection || "");
    return d === "rtl" || d === "ltr" ? (d as "rtl" | "ltr") : "auto";
  });
  const mode = () => reader.shownMode();
  const measure = computed(() => {
    const limit = mode() === "reader" ? readingMeasure(size()) : ORIGINAL_LIMIT;
    return Html.readingColumnWidth(props.width, limit);
  });
  const offset = computed(() => (mode() === "reader" ? Html.readingColumnOffset(props.width, measure()) : 0));
  const html = computed(() => {
    const ready = reader.render();
    if (!ready) return "";
    // Pictures stay unlinked: a press on one comes as `onImagePress`, and a
    // picture inside the sender's own link stays that link.
    // Reading is rebuilt without the sender's alt text; each picture borrows
    // it from the sender's document, so it is still named and described.
    if (mode() === "reader") {
      return Html.toHtml(ready.reader?.document ?? null, { linkImages: false, alts: Html.imageAlts(ready.document) });
    }
    if (mode() === "original") return Html.toHtml(ready.document, { linkImages: false });
    return "";
  });
  const plain = computed(() => {
    if (mode() !== "plain") return null;
    // Markers only mean pictures when the text was made from the HTML.
    return Html.plainDocument(Html.readableText(reader.body().text), reader.body().source === "html");
  });
  const styles = computed<TextViewStyles>(() => {
    const s = size();
    // Message text is 15 on 24 (1.6); the sender's own layout keeps a tighter
    // line, closer to what it was written for.
    const line = Math.round(s * (mode() === "original" ? 1.45 : 1.6));
    const h = (scale: number) => ({ fontSize: Math.round(s * scale), lineHeight: Math.round(s * scale * 1.3) });
    return {
      root: { fontSize: s, lineHeight: line, writingDirection: direction() },
      paragraph: { fontSize: s, lineHeight: line },
      listItem: { fontSize: s, lineHeight: line },
      tableCell: { fontSize: s },
      tableHeaderCell: { fontSize: s },
      heading1: h(1.6),
      heading2: h(1.35),
      heading3: h(1.2),
      heading4: h(1.1),
      heading5: h(1),
      heading6: h(1),
      code: { fontSize: Math.round(s * 0.92) },
      // Smaller than the body, but relative to it: TextView's own <small> is
      // a fixed size, which falls further behind as the base size and the
      // zoom grow. Never under the zoom floor's 80%.
      small: { fontSize: Math.round(s * SMALL_RATIO) },
      superscript: { fontSize: Math.round(s * SMALL_RATIO) },
      subscript: { fontSize: Math.round(s * SMALL_RATIO) },
    };
  });
  const classes = computed(() => {
    const reading = mode() === "reader";
    return {
      root: cx("font-sans text-foreground gap-3", reading && "gap-4"),
      paragraph: "text-foreground",
      heading: "text-bright font-semibold",
      link: "text-primary underline",
      blockquote: "border-l-2 border-border pl-3 text-text-secondary",
      code: "font-mono bg-muted",
      codeBlock: "font-mono bg-muted rounded-(--radius) p-3",
      rule: "bg-border",
      // Mail tables carry no borders, as a browser draws them: a picture grid
      // is columns, not boxes. A data table reads by its tinted header row
      // and a line between its rows; a picture grid leaves `toHtml` one
      // table per row, so its only row draws no line.
      tableGrid: "border-0",
      tableRow: "border-0 border-t border-border first:border-t-0",
      tableCell: "border-0 px-2 py-1",
      tableHeaderCell: "border-0 px-2 py-1 font-semibold bg-muted",
      listMarker: "text-text-secondary",
    };
  });
  return (
    <View
      testID="message-body"
      selectable
      onSelectionChange={(e) => props.onSelection(e.text)}
      // The items replace the system's, so Copy and Select All are named too.
      contextMenu={props.onReply ? [
        { role: "copy" },
        { role: "selectAll" },
        { type: "separator" },
        { label: "Reply", onSelect: () => props.onReply?.("reply") },
        { label: "Reply All", onSelect: () => props.onReply?.("replyAll") },
      ] : undefined}
      style={{ marginLeft: offset(), width: measure(), direction: direction() === "rtl" ? "rtl" : "ltr" }}
    >
      <If
        when={mode() === "plain"}
        else={
          <BodyTextView
            testID="message-body-text"
            html={html()}
            text={{ classes: classes(), styles: styles(), column: measure(), onLink: props.onLink }}
            textRef={props.textRef}
          />
        }
      >
        <TextView
          testID="message-body-text"
          document={plain()}
          selectable
          links="report"
          classes={classes()}
          styles={styles()}
          onLinkPress={(e) => props.onLink(e.url)}
          ref={(ref) => props.textRef?.(ref)}
        />
      </If>
    </View>
  );
}
