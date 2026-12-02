import { expect, test } from "nsh/test";
import { assertGuarded, openGuarded } from "../../testing/previewGuard";

test("the assistant history view forwards the system clock to text and accessibility", async () => {
  const { app, guard } = await openGuarded("./fixtures/CjkApp.tsx", {
    width: 1100, height: 760, platform: "linux", locale: "en-US",
    localeSettings: { hourCycle: "h23" }, clock: { time: new Date(2026, 9, 22, 15, 5, 7) },
  });
  await app.waitFor("Send email");
  await app.type("label:Message AI", "/history");
  await app.keyboard.press("enter");
  await app.waitFor("text:AI · History");
  expect(app.shows("text:10/22/2026, 15:05:07")).toBe(true);
  expect(app.shows("label:10/22/2026, 15:05:07 · Draft a reply")).toBe(true);
  await app.setLocaleSettings({ hourCycle: "h12" });
  expect(app.shows("text:10/22/2026, 3:05:07 PM")).toBe(true);
  expect(app.shows("label:10/22/2026, 3:05:07 PM · Draft a reply")).toBe(true);
  assertGuarded(guard);
});
