// The production event editor on the calendar's synthetic backend. Clock
// labels and typing may follow the system; saved moments must not change.
import { expect, open, test } from "nsh/test";
import { backend, writes, type Call } from "./testing/stub";

const NOW = new Date(2026, 11, 2, 12, 0);

async function editor(cycle: "h12" | "h23") {
  const log: Call[] = [];
  const app = await open("./testing/CalendarHarness.tsx", {
    modules: backend(log, []), platform: "linux", width: 1100, height: 800,
    locale: "en-US", localeSettings: { hourCycle: cycle }, clock: { time: NOW },
  });
  await app.waitFor("id:calendar-view");
  await app.press("id:calendar-new-event");
  await app.waitFor("id:event-composer");
  return { app, log };
}

test("event entry follows the system clock and keeps a half-hour across midnight", async () => {
  const { app, log } = await editor("h12");
  expect(app.value("id:event-start-time-field")).toBe("1:00 PM");
  expect(app.value("id:event-end-time-field")).toBe("2:00 PM");
  await app.clear("id:event-end-time-field");
  await app.type("id:event-end-time-field", "1:30 PM");
  await app.clear("id:event-start-time-field");
  await app.type("id:event-start-time-field", "11:45 pm");
  expect(app.value("id:event-start-time-field")).toBe("11:45 pm");
  expect(app.value("id:event-end-time-field")).toBe("12:15 AM");
  await app.type("id:event-title-field", "Midnight planning");
  expect(app.value("id:event-start-time-field")).toBe("11:45 PM");
  expect(writes(log)).toEqual([]);
  await app.press("id:event-save-button");
  await app.waitUntil(() => writes(log).length === 1);
  const body = JSON.parse(String(writes(log)[0].params.body));
  expect(body.start.dateTime).toBe(new Date(2026, 11, 2, 23, 45).toISOString());
  expect(body.end.dateTime).toBe(new Date(2026, 11, 3, 0, 15).toISOString());
});

test("invalid or partial event time blocks Save and strict HH:mm still works", async () => {
  const { app, log } = await editor("h12");
  await app.type("id:event-title-field", "Planning");
  await app.clear("id:event-start-time-field");
  await app.type("id:event-start-time-field", "3:0");
  expect(app.value("id:event-start-time-field")).toBe("3:0");
  expect(app.enabled("id:event-save-button")).toBe(false);
  expect(app.shows("text:Enter valid dates (YYYY-MM-DD) and times (h:mm AM/PM or HH:mm)")).toBe(true);
  await app.type("id:event-start-time-field", "0 PM junk");
  expect(app.enabled("id:event-save-button")).toBe(false);
  expect(writes(log)).toEqual([]);
  await app.clear("id:event-start-time-field");
  await app.type("id:event-start-time-field", "15:05");
  expect(app.enabled("id:event-save-button")).toBe(true);
  expect(app.value("id:event-end-time-field")).toBe("4:05 PM");
  await app.type("id:event-title-field", " review");
  expect(app.value("id:event-start-time-field")).toBe("3:05 PM");
  await app.setLocaleSettings({ hourCycle: "h23" });
  expect(app.value("id:event-start-time-field")).toBe("15:05");
  expect(app.value("id:event-end-time-field")).toBe("16:05");
  expect(writes(log)).toEqual([]);
  await app.press("id:event-save-button");
  await app.waitUntil(() => writes(log).length === 1);
  const body = JSON.parse(String(writes(log)[0].params.body));
  expect(body.start.dateTime).toBe(new Date(2026, 11, 2, 15, 5).toISOString());
  expect(body.end.dateTime).toBe(new Date(2026, 11, 2, 16, 5).toISOString());
});

test("all-day entry ignores incomplete clocks and writes dates only", async () => {
  const { app, log } = await editor("h12");
  await app.type("id:event-title-field", "Planning day");
  await app.clear("id:event-start-time-field");
  await app.type("id:event-start-time-field", "3:");
  expect(app.enabled("id:event-save-button")).toBe(false);
  await app.press("text:All day");
  expect(app.shows("id:event-start-time-field")).toBe(false);
  expect(app.shows("id:event-end-time-field")).toBe(false);
  expect(app.enabled("id:event-save-button")).toBe(true);
  expect(writes(log)).toEqual([]);
  await app.press("id:event-save-button");
  await app.waitUntil(() => writes(log).length === 1);
  const body = JSON.parse(String(writes(log)[0].params.body));
  expect(body.start).toEqual({ date: "2026-12-02" });
  expect(body.end).toEqual({ date: "2026-12-03" });
});
