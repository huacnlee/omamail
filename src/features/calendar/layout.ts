// The calendar page's measured width, and whether it is narrow: a phone, or
// a desktop window made small. Narrow, the toolbar takes two rows, the month
// is a compact grid over the chosen day's events, the week opens as a day,
// and the editor fills the window. Decided by the page's width, not the
// platform, so a narrow desktop window gets the same layout.
import { signal } from "nsh";
import { scaled } from "../../ui";

/** Below this (in points at the ui scale) the page is narrow. */
export const NARROW_WIDTH = 720;

const width = signal(0);

/** The calendar page reports its width here as it is laid out. */
export function setPageWidth(value: number) {
  width.set(value);
}

/** The page is narrow (and measured). */
export function narrow(): boolean {
  const value = width();
  return value > 0 && value < scaled(NARROW_WIDTH);
}
