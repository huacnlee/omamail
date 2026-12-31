// Apple's compose header has no boxes: a text field shows its caret, and From,
// which has none, keeps its focus border.
import { expect, open, test } from "nsh/test";

test("on a Mac the header is lines, and From still shows the keyboard's focus", async () => {
  const app = await open("../../shell/fixtures/WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("mod+shift+p");
  await app.keyboard.press("c");
  await app.waitFor("text:Subject:");
  const border = () => app.viewStyle("id:compose-from-trigger")?.borderColors?.[0];
  const resting = border();
  let marked = false;
  // Headless, From is two stops back from To; on a Mac it is one.
  for (let i = 0; i < 3 && !marked; i++) {
    await app.keyboard.press("shift+tab");
    await app.wait(250);
    marked = border() !== resting;
  }
  expect(marked).toBe(true);
});
