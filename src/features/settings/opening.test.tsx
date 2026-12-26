import { expect, open, test } from "nsh/test";
import { guardNative } from "../../testing/previewGuard";

const shortcut = "id:settings-open-on-shortcut";
const bar = "id:settings-open-on-click";

async function openSettings(prepare: () => boolean, saved = "Window") {
  const guard = guardNative({ os: "linux", answers: { "InboxWorkspace.prepareShortcut": prepare, "Backend.readConfig": () => null } });
  const app = await open("./fixtures/Opening.tsx", {
    modules: guard.modules, platform: "linux", width: 900, height: 600,
    storage: { "omamail.settings": JSON.stringify({ openOnShortcut: saved }) },
  });
  await app.waitFor("text:Omamail is the default mail client");
  async function chooseDropDown() {
    await app.press(shortcut);
    await app.press("text:Drop-down");
  }
  return { app, guard, chooseDropDown };
}

test("refocusing Settings after an external default change locks only the shortcut to Window", async () => {
  const { app, guard, chooseDropDown } = await openSettings(() => true);
  await chooseDropDown();
  await app.waitFor(shortcut + " >> text:Drop-down");
  const main = app.window("main");
  await app.press("text:Change default externally");
  await main.pressClose();
  await app.reopen();
  await app.waitFor("text:Set as default");
  expect(app.shows(shortcut + " >> text:Window")).toBe(true);
  // The disabled trigger remains visible but cannot open its menu.
  await app.press(shortcut).catch(() => undefined);
  expect(app.shows("text:Drop-down")).toBe(false);
  await app.press(bar);
  await app.press("text:Drop-down");
  await app.waitFor(bar + " >> text:Drop-down");
  guard.assertNoCalls();
});

test("losing the default while Settings stays focused updates both rows on refusal", async () => {
  const { app, guard, chooseDropDown } = await openSettings(() => false);
  await app.press("text:Change default externally");
  await chooseDropDown();
  await app.waitFor("text:Set as default");
  expect(guard.answered).toContain("InboxWorkspace.prepareShortcut");
  expect(app.shows(shortcut + " >> text:Window")).toBe(true);
  guard.assertNoCalls();
});

test("a customized mail binding explains why the drop-down setting was refused", async () => {
  const { app, guard, chooseDropDown } = await openSettings(() => { throw new Error("bindings_custom"); });
  await chooseDropDown();
  await app.waitFor("text:Check your custom Super+Shift+E binding in bindings.lua");
  expect(app.shows(shortcut + " >> text:Window")).toBe(true);
  guard.assertNoCalls();
});

test("a failed startup migration shows an inactive shortcut until a successful retry", async () => {
  let first = true;
  const { app, guard, chooseDropDown } = await openSettings(() => {
    if (first) {
      first = false;
      throw new Error("bindings_custom");
    }
    return true;
  }, "Drop-down");
  await app.waitFor("text:Check your custom Super+Shift+E binding in bindings.lua");
  expect(app.shows(shortcut + " >> text:Window")).toBe(true);
  await chooseDropDown();
  await app.waitFor(shortcut + " >> text:Drop-down");
  expect(guard.answered.filter((call) => call === "InboxWorkspace.prepareShortcut").length).toBe(2);
  guard.assertNoCalls();
});

test("choosing Window after a failed migration persists and stops startup retries", async () => {
  const { app, guard } = await openSettings(() => { throw new Error("bindings_custom"); }, "Drop-down");
  await app.waitFor("text:Check your custom Super+Shift+E binding in bindings.lua");
  await app.press(shortcut);
  await app.keyboard.press("home");
  await app.keyboard.press("enter");
  const saved = JSON.parse(app.storage()["omamail.settings"]).openOnShortcut;
  expect(saved).toBe("Window");
  expect(app.shows("text:Drop-down is inactive. Check bindings.lua and select Drop-down to retry.")).toBe(false);
  guard.assertNoCalls();

  const restarted = await openSettings(() => true, saved);
  expect(restarted.app.shows(shortcut + " >> text:Window")).toBe(true);
  expect(restarted.guard.answered.includes("InboxWorkspace.prepareShortcut")).toBe(false);
  restarted.guard.assertNoCalls();
});
