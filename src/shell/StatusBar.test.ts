import { expect, test } from "nsh/test";
import * as Keys from "../keys/keymap";
import { isApple, keyCaps } from "../keys/labels";

test("every sheet row and hint is drawn as platform key caps, never raw binding text", () => {
  const texts: string[] = [];
  for (const group of Keys.helpGroups()) for (const row of group.rows) texts.push(row.keys);
  for (const context of ["list", "reader", "calendar"]) for (const h of Keys.hintsFor(context, [], true, null)) texts.push(h.key);
  for (const text of texts) {
    const caps = keyCaps(text);
    expect(caps.length > 0).toBe(true);
    for (const cap of caps) {
      expect(/\bmod\b/i.test(cap)).toBe(false);
      expect(cap.includes(" / ") || cap.includes(", ")).toBe(false);
      if (isApple()) expect(/Ctrl\+|Shift\+|Alt\+|Cmd\+/.test(cap)).toBe(false);
    }
  }
  expect(keyCaps("Shift+J / Shift+K").length).toBe(2);
});
