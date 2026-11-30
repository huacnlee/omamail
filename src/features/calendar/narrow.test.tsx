// The calendar at a phone's width (iPhone 17e, 402 × 874pt, base 16) and in
// a narrow desktop window: the toolbar takes two rows inside the width, the
// week opens as its day, the month is a compact grid over the chosen day's
// events, and the editor covers the window. Nothing is written by looking.
import { expect, open, test } from "nsh/test";

import { EVENT, backend, type Call, writes } from "./testing/stub";

type App = Awaited<ReturnType<typeof open>>;

const WIDTH = 402;

function outside(app: App, ids: string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const box = app.layout("id:" + id);
    if (!box) { out.push(id + ": missing"); continue; }
    if (box.x < -0.5 || box.x + box.width > WIDTH + 0.5) out.push(id + ": x=" + box.x + " w=" + box.width);
  }
  return out;
}

const TOOLBAR = ["calendar-toolbar", "calendar-previous", "calendar-date-picker", "calendar-next", "calendar-today",
  "calendar-new-event", "calendar-view-selector"];

for (const [name, platform] of [["an iPhone", "ios"], ["a narrow desktop window", "linux"]] as const) {
  test(`the calendar fits ${name} at 402pt`, async () => {
    const log: Call[] = [];
    const app = await open("./testing/CalendarHarness.tsx", {
      modules: backend(log, [EVENT]),
      platform,
      width: WIDTH,
      height: 874,
      safeArea: platform === "ios" ? { top: 59, bottom: 34 } : undefined,
    });
    await app.waitFor("id:calendar-view");
    // The harness's desktop window opens at 1100pt; the user narrows it.
    if (platform !== "ios") await app.setViewport(WIDTH, 874);
    await app.waitUntil(() => app.layout("id:calendar-view-selector") !== null);
    expect(outside(app, TOOLBAR)).toEqual([]);

    // The month: a compact grid, and the chosen day (today) lists its event.
    await app.press("id:calendar-view-selector-month");
    await app.waitFor("id:calendar-month-grid");
    await app.waitFor("text:Design review");
    expect(outside(app, ["calendar-month-grid", "calendar-month-day"])).toEqual([]);
    if (platform === "ios") {
      // Each day is a 44pt touch target.
      const today = app.layout("id:calendar-day-" + isoDay(new Date()))!;
      expect(today.height).toBeGreaterThanOrEqual(44);
    }

    // The week opens as its day; seven columns do not fit.
    await app.press("id:calendar-view-selector-week");
    await app.waitFor("id:calendar-week");
    await app.press("id:calendar-view-selector-day");
    await app.waitFor("text:Design review");
    expect(outside(app, ["calendar-week"])).toEqual([]);

    // An event's detail takes the page; Back returns.
    await app.press("text:Design review");
    await app.waitFor("id:calendar-event-detail");
    expect(outside(app, ["calendar-event-detail"])).toEqual([]);
    await app.keyboard.press("escape");
    await app.waitFor("id:calendar-event-detail", { state: "gone" });

    // The editor covers the window, its fields and actions inside it.
    await app.press("id:calendar-new-event");
    await app.waitFor("id:event-composer");
    await app.waitUntil(() => app.layout("id:event-save-button") !== null);
    expect(outside(app, ["event-composer", "event-title-field", "event-start-date-field", "event-save-button",
      "event-cancel-button"])).toEqual([]);
    expect(app.layout("id:event-composer")!.width).toBeGreaterThan(WIDTH * 0.8);
    expect(writes(log)).toEqual([]);
  });
}

test("a narrow page opens the week as its day", async () => {
  const log: Call[] = [];
  const app = await open("./testing/CalendarHarness.tsx", { modules: backend(log, [EVENT]), platform: "linux", width: 1100, height: 800 });
  await app.waitFor("id:calendar-view");
  await app.press("text:Week");
  await app.waitFor("id:calendar-week");
  expect(app.shows("id:calendar-view-selector-week")).toBe(true);
  await app.setViewport(WIDTH, 800);
  await app.waitUntil(() => app.texts().some((t) => /^\d{1,2} [A-Z][a-z]+ \d{4}$/.test(t)));
  expect(writes(log)).toEqual([]);
});

function isoDay(date: Date): string {
  const two = (n: number) => (n < 10 ? "0" : "") + n;
  return date.getFullYear() + "-" + two(date.getMonth() + 1) + "-" + two(date.getDate());
}
