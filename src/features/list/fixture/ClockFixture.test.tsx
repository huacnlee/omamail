import { expect, test } from "nsh/test";
import { assertGuarded, openGuarded } from "../../../testing/previewGuard";

test("mail rows, accessible names, tooltips and reader clocks follow the live hour cycle", async () => {
  const { app, guard } = await openGuarded("./ClockFixture.tsx", {
    platform: "linux", width: 460, height: 560,
    locale: "en-US", localeSettings: { hourCycle: "h12" },
  });
  await app.waitFor("text:Clock display");
  expect(app.shows("text:4:02 PM")).toBe(true);
  expect(app.accessibility("id:message-row-0")?.label).toContain("4:02 PM");
  expect(app.shows("text:Nov 27, 2026 4:02 PM")).toBe(true);
  expect(app.shows("text:5m")).toBe(true);
  expect(app.shows("text:Stored: 16:02 / Nov 27, 2026 16:02")).toBe(true);

  await app.hover("text:4:02 PM");
  await app.waitUntil(() => app.texts().filter((text) => text === "Nov 27, 2026 4:02 PM").length === 2);
  await app.setLocaleSettings({ hourCycle: "h23" });
  await app.waitFor("text:16:02");
  expect(app.accessibility("id:message-row-0")?.label).toContain("16:02");
  expect(app.shows("text:Nov 27, 2026 16:02")).toBe(true);
  expect(app.shows("text:5m")).toBe(true);
  expect(app.shows("text:Stored: 16:02 / Nov 27, 2026 16:02")).toBe(true);
  assertGuarded(guard);
});

test("a 12-hour reader date fits beside long recipients at compact width", async () => {
  const { app, guard } = await openGuarded("./ClockFixture.tsx", {
    platform: "linux", width: 320, height: 560,
    locale: "en-US", localeSettings: { hourCycle: "h12" },
  });
  await app.waitFor("text:Clock display");
  const inside = () => {
    const time = app.layout("id:reader-time")!;
    const header = app.layout("id:clock-header-container")!;
    expect(time.x >= header.x).toBe(true);
    expect(time.x + time.width <= header.x + header.width + 0.5).toBe(true);
    expect(app.shows("text:Nov 27, 2026 4:02 PM")).toBe(true);
  };
  inside();
  await app.press("id:reader-details");
  await app.waitFor("id:reader-to");
  inside();
  assertGuarded(guard);
});
