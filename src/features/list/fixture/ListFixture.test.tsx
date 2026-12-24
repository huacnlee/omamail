// The list preview never reaches the mail backend: every omamail-native export
// is replaced by the shared guard's recording stand-ins, from module load
// through a few interactions. Any call there (a request, nextEvent, a config
// read or write, a shutdown) would mean the fixture could touch the real
// accounts it must never see.
import { expect, test } from "nsh/test";
import { assertGuarded, openGuarded } from "../../../testing/previewGuard";

test("the list fixture makes no backend call, from module load on", async () => {
  const { app, guard } = await openGuarded("./ListFixture.tsx", { width: 420, height: 560, platform: "linux" });
  await app.waitFor("text:Ada Lovelace");
  // Acting in preview changes rows only: nothing is dispatched.
  await app.keyboard.press("ctrl+a");
  await app.waitFor("text:6 selected");
  await app.keyboard.press("escape");
  await app.keyboard.press("j");
  await app.keyboard.press("e");
  await app.waitFor("text:Archived");
  await app.rightClick("id:message-row-0");
  await app.waitFor("text:Reply all");
  await app.keyboard.press("escape");
  await new Promise((r) => setTimeout(r, 300));
  assertGuarded(guard);
});

test("a row's time, its name and its tooltip read on the system's clock", async () => {
  const { app, guard } = await openGuarded("./ListFixture.tsx", {
    width: 420, height: 560, platform: "linux", locale: "en-US", localeSettings: { hourCycle: "h12" },
    clock: { time: new Date(2026, 10, 27, 19, 2) },
  });
  await app.waitFor("text:Katherine Johnson");
  expect(app.shows("text:4:02 PM")).toBe(true);
  expect(app.accessibility("id:message-row-2")?.label).toContain("4:02 PM");
  expect(app.shows("text:4m")).toBe(true);
  await app.hover("text:4:02 PM");
  await app.waitFor("text:Nov 27, 2026 4:02 PM");
  await app.setLocaleSettings({ hourCycle: "h23" });
  await app.waitFor("text:16:02");
  expect(app.accessibility("id:message-row-2")?.label).toContain("16:02");
  expect(app.shows("text:4m")).toBe(true);
  assertGuarded(guard);
});
