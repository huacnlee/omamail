// A press outside the search field hands the keyboard back to the mail. A
// text field keeps the focus through presses outside it, so without this the
// mail keys (j, d, the arrows) kept typing into the query after the user had
// clicked a message or the list's blank space.
import { expect, open, test } from "nsh/test";

async function searching() {
  const app = await open("./fixtures/WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("/");
  await app.waitFor("text:leave"); // the field has the focus ("esc leave")
  await app.keyboard.press("x");
  await app.waitUntil(() => app.value("id:header-search") === "x");
  return app;
}

test("pressing a message while searching releases the field, and the list keys act on the list", async () => {
  const app = await searching();
  await app.press("id:message-row-1");
  await app.waitUntil(() => !app.shows("text:leave"));
  await app.keyboard.press("down");
  await app.keyboard.press("j");
  await app.keyboard.press("d");
  // None of them reached the field, which keeps what was typed.
  expect(app.value("id:header-search")).toBe("x");
  // `?` is the shortcut sheet again, not text.
  await app.keyboard.press("shift+/");
  await app.waitFor("text:Keyboard shortcuts");
  expect(app.value("id:header-search")).toBe("x");
});

test("pressing blank space below the list while searching releases the field", async () => {
  const app = await searching();
  // Below the six rows: no row, no control, nothing `press` can name, so a
  // pointer goes down there (a desktop's mouse arrives as this same touch).
  await app.touch([{ id: 1, actions: [{ type: "down", target: "id:main-pane", position: { x: 20, y: 640 } }, { type: "up" }] }]);
  await app.waitUntil(() => !app.shows("text:leave"));
  await app.keyboard.press("j");
  expect(app.value("id:header-search")).toBe("x");
});
