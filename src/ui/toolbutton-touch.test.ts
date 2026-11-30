// A tool button's press target on mobile reaches 44pt (iOS) without a change
// to its drawn box; the desktops keep the drawn box as the target.
import { expect, test } from "nsh/test";
import { TOUCH_TARGET, toolButtonHitSlop } from "./ActionBar";
import { scaled } from "./font";
import { HEIGHT_PT } from "./tokens";

test("tool buttons reach a touch target on mobile only", () => {
  expect(toolButtonHitSlop("small", true, true)).toBe(undefined);
  expect(toolButtonHitSlop("large", false, true)).toBe(undefined);
  // At this process's base size (16 on mobile): the drawn box plus the slop
  // on each side reaches the target.
  const slop = toolButtonHitSlop("small", true, false) as number;
  expect(slop).toBeGreaterThan(0);
  expect(scaled(HEIGHT_PT.small) + slop * 2 >= TOUCH_TARGET).toBe(true);
  // A labelled button is wide already: only its height grows.
  expect(toolButtonHitSlop("small", false, false)).toEqual({ top: slop, bottom: slop });
});
