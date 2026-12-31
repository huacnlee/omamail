// Whether the interface is drawn for touch: the phone's navigation (on a
// compact window), 44pt touch targets, the safe area and room for the
// on-screen keyboard. Convention over configuration, no setting:
//
// - Mobile (iOS, Android) is touch.
// - A desktop OS is touch when its display is phone-sized: a Linux phone
//   such as Omarchy Mobile reports itself as a desktop (NSH has no touch
//   idiom there), but no desktop monitor is under 600pt on its shorter side.
//
// Liquid Glass (Glass.tsx) and nsh/base's bottom-sheet menus stay with the
// platform: the system draws them, not the layout.
import { horizontalSizeClass, platform } from "nsh";
import { displays } from "nsh/desktop";
import { appleLook } from "./theme";

/** A display whose shorter side is under this (points) is a phone's or a small tablet's. */
export const PHONE_DISPLAY = 600;

/** Whether `sizes` (each display's width and height in points) are all phone-sized; none is not. */
export function phoneDisplays(sizes: readonly { width: number; height: number }[]): boolean {
  return sizes.length > 0 && sizes.every((s) => Math.min(s.width, s.height) > 0 && Math.min(s.width, s.height) < PHONE_DISPLAY);
}

/** The interface is drawn for touch (reactive: the displays can change). */
export function touchUI(): boolean {
  if (!platform.desktop) return true;
  if (platform.idiom === "terminal") return false;
  return phoneDisplays(displays().map((d) => d.bounds.size));
}

/**
 * A phone's bottom toolbar floats over the message list, which runs to the
 * screen's edge under it (reactive): an iPhone in Apple's look.
 */
export function toolbarFloats(): boolean {
  return !platform.desktop && appleLook() && horizontalSizeClass() === "compact";
}
