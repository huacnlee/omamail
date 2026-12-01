// A press outside the search field hands the keyboard back to the mail. A
// text field keeps the focus through presses outside it, so without this the
// mail keys (j, d, the arrows) kept typing into the query after the user had
// clicked a message or the list's blank space.
//
// The first test runs headless and with --target macos (the real field).
// The pointer-down tests use `touch`, which NSH drives headless only, so they
// return early on a real platform.
import { expect, open, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;
async function onPlatform(app: App): Promise<boolean> {
  try {
    await app.screenshot();
    return true;
  } catch (error) {
    if (!String((error as Error).message).includes("real platform")) throw error;
    return false;
  }
}

async function searching() {
  const app = await open("./fixtures/WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("/");
  await app.waitFor("text:leave"); // the field has the focus ("esc leave")
  await app.keyboard.press("x");
  await app.waitUntil(() => app.value("id:header-search") === "x");
  return app;
}

// The reader shows a subject a second time, beside its row in the list.
const reading = (app: { texts(): string[] }, subject: string) => app.texts().filter((t) => t === subject).length >= 2;

test("pressing a message while searching releases the field, and the mail keys act on the mail", async () => {
  const app = await searching();
  await app.press("id:message-row-1");
  await app.waitUntil(() => !app.shows("text:leave"));
  await app.waitUntil(() => reading(app, "Compiler review on Thursday"));
  // Down and j move the cursor (the reader follows it), not the caret.
  await app.keyboard.press("down");
  await app.waitUntil(() => reading(app, "Trajectory figures, a very long subject line that has to elide before the time"));
  await app.keyboard.press("j");
  await app.waitUntil(() => reading(app, "Your invoice is ready"));
  await app.keyboard.press("d");
  // None of them reached the field, which keeps what was typed.
  expect(app.value("id:header-search")).toBe("x");
  // `?` is the shortcut sheet again, not text.
  await app.keyboard.press("shift+/");
  await app.waitFor("text:Keyboard shortcuts");
  expect(app.value("id:header-search")).toBe("x");
});

test("a pointer going down on the mail pane away from its controls releases the field", async () => {
  const app = await searching();
  if (await onPlatform(app)) return;
  // `press` names only pressable views, so the pointer goes down on the pane
  // itself (a desktop's mouse arrives as this same touch, pointerType mouse).
  await app.touch([{ id: 1, actions: [{ type: "down", target: "id:main-pane", position: { x: 20, y: 640 } }, { type: "up" }] }]);
  await app.waitUntil(() => !app.shows("text:leave"));
  await app.keyboard.press("j");
  expect(app.value("id:header-search")).toBe("x");
});

test("a pointer going down on the status line releases the field", async () => {
  const app = await searching();
  if (await onPlatform(app)) return;
  await app.touch([{ id: 1, actions: [{ type: "down", target: "id:status-bar", position: { x: 600, y: 10 } }, { type: "up" }] }]);
  await app.waitUntil(() => !app.shows("text:leave"));
  await app.keyboard.press("j");
  expect(app.value("id:header-search")).toBe("x");
});
