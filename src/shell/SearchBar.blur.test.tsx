// A press on the mail while searching takes the keyboard from the search
// field, so the mail keys act on the mail (NSH ends a field's editing on a
// press outside it).
import { expect, open, test } from "nsh/test";

// The reader shows a subject a second time, beside its row in the list.
const reading = (app: { texts(): string[] }, subject: string) => app.texts().filter((t) => t === subject).length >= 2;

test("pressing a message while searching hands the mail keys back to the mail", async () => {
  const app = await open("./fixtures/WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("/");
  await app.waitFor("text:leave"); // "esc leave": the field has the focus
  await app.keyboard.press("x");
  await app.waitUntil(() => app.value("id:header-search") === "x");
  await app.press("id:message-row-1");
  await app.waitUntil(() => !app.shows("text:leave"));
  await app.waitUntil(() => reading(app, "Compiler review on Thursday"));
  await app.keyboard.press("down");
  await app.waitUntil(() => reading(app, "Trajectory figures, a very long subject line that has to elide before the time"));
  await app.keyboard.press("j");
  await app.waitUntil(() => reading(app, "Your invoice is ready"));
  expect(app.value("id:header-search")).toBe("x");
});
