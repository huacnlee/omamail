// Picking a recipient from the contact book's matches: Down and Up walk the
// list and Return takes the highlighted row, a press takes any row, and the
// keys stay the field's when nothing is listed (#637). Synthetic contacts only.
import { expect, test } from "nsh/test";
import { assertGuarded, openGuarded } from "../../testing/previewGuard";

async function start() {
  const { app, guard } = await openGuarded("./fixtures/Cjk.tsx", { width: 1000, height: 760 });
  await app.press("id:new");
  await app.waitFor("id:compose");
  return { app, guard };
}

type App = Awaited<ReturnType<typeof start>>["app"];

function to(app: App): string {
  return (app.texts() as string[]).find((t) => t.startsWith("to="))?.slice(3) ?? "";
}

async function until(app: App, check: () => boolean, what: string, timeout = 2000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error(`${what}; on screen: ${(app.texts() as string[]).join(" | ")}`);
    await app.wait(25);
  }
}

test("To: Down and Return take the second match", async () => {
  const { app, guard } = await start();
  await app.type("id:compose-to", "example");
  await app.waitFor("id:compose-to-suggestion-2");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await until(app, () => to(app) === "李雷 <lilei@example.cn>, ", "Down then Return picks the second contact");
  assertGuarded(guard);
});

test("To: Up from the first match wraps to the last", async () => {
  const { app, guard } = await start();
  await app.type("id:compose-to", "example");
  await app.waitFor("id:compose-to-suggestion-2");
  await app.keyboard.press("up");
  await app.keyboard.press("enter");
  await until(app, () => to(app) === "王小明 <wang@example.cn>, ", "Up then Return picks the last contact");
  assertGuarded(guard);
});

test("To: a press on a later match makes it a chip", async () => {
  const { app, guard } = await start();
  await app.type("id:compose-to", "example");
  await app.waitFor("id:compose-to-suggestion-1");
  await app.press("id:compose-to-suggestion-1");
  await until(app, () => to(app) === "李雷 <lilei@example.cn>, ", "the pressed contact is a chip");
  assertGuarded(guard);
});

