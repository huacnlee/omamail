// What floats over the content (menus, popovers, dialogs, notices, the bars'
// buttons) in Apple's look, and on phones and tablets whatever the theme:
// Liquid Glass where the system draws it, its closest stand-in elsewhere.
// Desktops outside Apple's look keep an opaque surface with one border.
//
// The rules (NSH's design guides, "Liquid Glass and macOS-style interfaces"):
// - The color is the glass's tint. A fill over the glass turns it into a flat
//   gray slab, so `liquid` has a clear background.
// - The surface draws its own edge, a hairline and one soft shadow: the
//   material has none on a white page. In dark the light line is an inset, as
//   outside the edge the glass refracts it into smears.
// - One layer: nothing on a glass surface is glass itself. Its controls are
//   washes of the text color.
// - The window, its panes and the message stay opaque.
import { platform, token, View, type JSX, type ViewStyle } from "nsh";
import { scaled } from "./font";
import { appleLook } from "./theme";
import { cx } from "./tokens";

/** Whether the floating surfaces are glass (reactive): Apple's look, and every phone and tablet. */
export function glassy(): boolean {
  return !platform.desktop || appleLook();
}

/** What a system draws behind a floating surface: Liquid Glass, a blur, or a plain fill. */
export type Material = "liquid" | "blur" | "opaque";

/** The material of `os` at `version` (`platform.version`; a headless test has none, and gets the older system's). */
export function materialOf(os: string, version: string): Material {
  const major = Number.parseInt(version, 10) || 0;
  if (os === "macos" || os === "ios") return major >= 26 ? "liquid" : "blur";
  if (os === "android") return major >= 33 ? "liquid" : major >= 31 ? "blur" : "opaque";
  return "opaque";
}

const MATERIAL = materialOf(platform.os, platform.version);

/** The popover color (`#rrggbb`; reactive: the appearance shown). */
function popoverColor(): string {
  const color = String((token as unknown as (name: string) => unknown)("popover") ?? "");
  return /^#[0-9a-f]{6}/i.test(color) ? color.slice(0, 7) : "#ffffff";
}

/** Whether `color` (`#rrggbb`) is a dark surface: an Omarchy palette does not follow the appearance. */
function isDark(color: string): boolean {
  const part = (at: number) => Number.parseInt(color.slice(at, at + 2), 16);
  return 0.299 * part(1) + 0.587 * part(3) + 0.114 * part(5) < 128;
}

function withAlpha(color: string, alpha: number): string {
  return color + Math.round(alpha * 255).toString(16).padStart(2, "0");
}

/**
 * A surface's color and edge on `material`, for the popover color `popover`.
 * A `panel` holds rows of text over whatever is behind it (a menu, an alert),
 * so it is tinted a little more than a `bar` of buttons.
 */
export function glassSurface(popover: string, kind: "bar" | "panel", material: Material): ViewStyle {
  const dark = isDark(popover);
  const boxShadow = dark
    ? "0 0 0 0.5px rgba(0,0,0,0.48), 0 6px 20px rgba(0,0,0,0.42), inset 0 0 0 0.5px rgba(255,255,255,0.14)"
    : "0 0 0 0.5px rgba(0,0,0,0.16), 0 6px 20px rgba(0,0,0,0.10)";
  const shape = { borderWidth: 0, boxShadow } as const;
  switch (material) {
    case "liquid":
      return {
        ...shape,
        backgroundColor: "transparent",
        glassEffect: "regular",
        glassTintColor: withAlpha(popover, dark ? (kind === "panel" ? 0.55 : 0.42) : kind === "panel" ? 0.44 : 0.32),
      };
    case "blur":
      return { ...shape, backgroundColor: withAlpha(popover, 0.78), backdropFilter: "blur(24px) saturate(1.6)" };
    case "opaque":
      return { ...shape, backgroundColor: popover };
  }
}

/** The style of a glass surface with corners of `radius` points at base 14 (scaled); `full` for a capsule. */
export function glassStyle(radius: number | "full", kind: "bar" | "panel" = "panel"): ViewStyle {
  const corners: ViewStyle = { borderRadius: radius === "full" ? 9999 : scaled(radius), borderCurve: "continuous" };
  return { ...(appleLook() ? glassSurface(popoverColor(), kind, MATERIAL) : plainGlass(kind)), ...corners };
}

/** The glass of a phone or tablet outside Apple's look (Android, the Omarchy theme): the material alone, a panel's tinted. */
function plainGlass(kind: "bar" | "panel"): ViewStyle {
  return {
    glassEffect: "regular",
    glassTintColor: kind === "panel" ? withAlpha(popoverColor(), 0xb0 / 255) : undefined,
    backdropFilter: "blur(24px)",
  };
}

/** The surface classes of a floating panel: none on glass (no fill, no border), else `opaque`. */
export function surfaceClass(opaque: string): string {
  return glassy() ? "" : opaque;
}

export interface GlassGroupProps {
  /** Bar buttons that share one capsule. */
  children?: JSX.Element;
  testID?: string;
  class?: string;
}

/**
 * Bar buttons on one glass capsule, as iOS 26 and macOS 26 group a bar's
 * buttons. Without glass it is a plain row: the buttons draw their own hover
 * and press.
 */
export function GlassGroup(props: GlassGroupProps) {
  return (
    <View
      testID={props.testID}
      class={cx("flex-row items-center", props.class)}
      style={glassy() ? glassStyle("full", "bar") : undefined}
    >
      {props.children}
    </View>
  );
}
