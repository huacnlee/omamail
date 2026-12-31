import { expect, test } from "nsh/test";
import { mailboxHue } from "./hues";

test("Archive and All mail share a glyph and can be listed together, so their colors differ", () => {
  expect(mailboxHue("archive") === mailboxHue("all")).toBe(false);
});
