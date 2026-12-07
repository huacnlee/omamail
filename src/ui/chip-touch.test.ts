// A chip's remove button reaches 44pt on touch at base 14 and up, and its
// slop stays inside the gaps between chips and rows and the field's padding at
// every base size; the desktops keep the old 4pt slop.
import { expect, test } from "nsh/test";
import { TOUCH_TARGET } from "./ActionBar";
import { chipRemoveHitSlop } from "./ChipInput";

// scaled() at a given base size, to the half point.
const at = (base: number) => (points: number) => (base === 14 ? points : Math.round((points * base) / 14 * 2) / 2);

test("chip remove button reaches a touch target on touch only", () => {
  expect(chipRemoveHitSlop(false)).toBe(4);
  for (const base of [8, 10, 11, 12, 14, 16, 20, 32]) {
    const size = at(base);
    const slop = chipRemoveHitSlop(true, size) as { top: number; bottom: number; left: number; right: number };
    // Drawn w-10 h-8, in rows gap-y-3 apart inside py-1.5, all scaled.
    expect(slop.top + slop.bottom <= size(12)).toBe(true);
    expect(Math.max(slop.top, slop.bottom) <= size(6)).toBe(true);
    // Right of the button: the chip's pr-0.5 and the row's gap-x-1.
    expect(slop.right <= size(2) + size(4)).toBe(true);
    if (base >= 14) {
      expect(size(40) + slop.left + slop.right >= TOUCH_TARGET).toBe(true);
      expect(size(32) + slop.top + slop.bottom >= TOUCH_TARGET).toBe(true);
    }
  }
  expect(chipRemoveHitSlop(true, at(14))).toEqual({ top: 6, bottom: 6, left: 2, right: 2 });
});
