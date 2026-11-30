// Liquid Glass on mobile. iOS 26 draws its floating chrome (bar buttons,
// menus, popovers, alerts, banners) on a glass material rather than an opaque
// fill; on a phone the app does the same so it reads as an iPhone app. Glass
// is drawn on iOS 26 and macOS 26 and later; elsewhere nsh draws the blur in
// `backdropFilter` instead, so every glass surface here carries one.
// Desktops keep the Omarchy look: an opaque surface with one border.
import { platform, token, View, type JSX } from "nsh";
import { scaled } from "./font";
import { cx } from "./tokens";

/** Whether the floating surfaces are glass: mobile (phones, tablets). Fixed for the run. */
export const GLASS = !platform.desktop;

/** The fallback blur where the system has no glass. */
const BLUR = "blur(24px)";

/** The popover color at `alpha` (0-255), for a glass tint (`#rrggbbaa`; reactive: the appearance shown). */
function popoverAt(alpha: number): string {
  const color = String((token as unknown as (name: string) => unknown)("popover") ?? "");
  if (!/^#[0-9a-f]{8}$/i.test(color)) return color;
  return color.slice(0, 7) + alpha.toString(16).padStart(2, "0");
}

/**
 * The style of a glass surface with corners of `radius` points at base 14
 * (scaled); `full` for a capsule. A `panel` holds rows of text over whatever
 * scrolls behind it (a menu, a popover, an alert): its glass takes on the
 * popover color so the text stays legible, as iOS tints a menu's glass.
 */
export function glassStyle(radius: number | "full", kind: "bar" | "panel" = "panel") {
  return {
    glassEffect: "regular" as const,
    glassTintColor: kind === "panel" ? popoverAt(0xb0) : undefined,
    backdropFilter: BLUR,
    borderRadius: radius === "full" ? 9999 : scaled(radius),
    borderCurve: "continuous" as const,
  };
}

/** The surface classes of a floating panel: glass on mobile (no fill, no border), else `opaque`. */
export function surfaceClass(opaque: string): string {
  return GLASS ? "" : opaque;
}

export interface GlassGroupProps {
  /** Bar buttons that share one capsule. */
  children?: JSX.Element;
  testID?: string;
  class?: string;
}

/**
 * Bar buttons on one glass capsule, as iOS 26 groups a bar's buttons. On a
 * desktop it is a plain row: the buttons draw their own hover and press.
 */
export function GlassGroup(props: GlassGroupProps) {
  return (
    <View
      testID={props.testID}
      class={cx("flex-row items-center", props.class)}
      style={GLASS ? glassStyle("full", "bar") : undefined}
    >
      {props.children}
    </View>
  );
}
