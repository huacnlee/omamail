// The calendar page on a stand-in backend: one Gmail account's Google
// calendar with one event today. What it asks the backend, what it shows,
// and that nothing is written before the owner says so.
import { expect, open, test } from "nsh/test";

import { localTime } from "./composer";
import { EVENT, TOMORROW, backend, openCalendar, today, writes, type Call } from "./testing/stub";

test("the week lists the Google calendar's range and shows its event", async () => {
  const { app, log } = await openCalendar();
  await app.waitFor("text:Design review");
  const list = log.find((r) => r.method === "calendar.request" && r.params.operation === "list")!;
  expect(list.params.source?.kind).toBe("google");
  expect(typeof list.params.start).toBe("string");
  expect(writes(log)).toEqual([]);
});

test("an event opens its detail, and deleting asks before anything is written", async () => {
  const { app, log } = await openCalendar();
  await app.press("text:Design review");
  await app.waitFor("id:calendar-event-detail");
  await app.waitFor("text:Bring the sketches");
  expect(app.shows("text:Room 4")).toBe(true);
  await app.press("id:event-delete");
  await app.waitFor("text:This event will be permanently deleted.");
  expect(writes(log)).toEqual([]);
  await app.press("id:event-delete-all");
  await app.waitUntil(() => writes(log).some((r) => r.params.operation === "delete"));
});

test("the views switch, and the agenda says when the range is empty", async () => {
  const { app } = await openCalendar([]);
  await app.press("text:Month");
  await app.waitFor("id:calendar-month");
  await app.press("text:Day");
  await app.waitFor("id:calendar-week");
  await app.press("text:Agenda");
  await app.waitFor("text:No upcoming events in this date range.");
});

test("c opens the editor, and only Create event writes", async () => {
  const { app, log } = await openCalendar();
  await app.waitFor("text:Design review");
  await app.keyboard.press("c");
  await app.waitFor("id:event-composer");
  await app.type("id:event-title-field", "Planning");
  expect(writes(log)).toEqual([]);
  await app.press("id:event-save-button");
  await app.waitUntil(() => writes(log).some((r) => r.params.operation === "create"));
  const created = writes(log).find((r) => r.params.operation === "create")!;
  expect(JSON.stringify(created.params)).toContain("Planning");
});

test("an event dragged down is written at its new time only on release", async () => {
  const { app, log } = await openCalendar();
  await app.waitFor("text:Design review");
  await app.dragAndHold("text:Design review", { y: 120 });
  expect(writes(log)).toEqual([]);
  await app.drop();
  await app.waitUntil(() => writes(log).some((r) => r.params.operation === "update"));
  const update = writes(log).find((r) => r.params.operation === "update")!;
  const body = JSON.parse(String(update.params.body));
  expect(new Date(body.start.dateTime).getTime()).toBeGreaterThan(today(10).getTime());
});

test("a month event carried to the next day is written there only on release", async () => {
  const { app, log } = await openCalendar();
  await app.press("text:Month");
  await app.waitFor("id:calendar-month");
  const cell = app.layout("id:calendar-day-" + isoDay(today(0)))!;
  const chip = "text:" + app.texts().find((t) => t.endsWith("Design review"))!;
  await app.dragAndHold(chip, { x: cell.width, y: 0 });
  expect(writes(log)).toEqual([]);
  await app.drop();
  await app.waitUntil(() => writes(log).some((r) => r.params.operation === "update"));
  const body = JSON.parse(String(writes(log).find((r) => r.params.operation === "update")!.params.body));
  const moved = new Date(body.start.dateTime);
  expect(isoDay(moved)).toBe(isoDay(new Date(today(10).getTime() + 86400000)));
  expect(moved.getHours()).toBe(10);
});

function isoDay(date: Date): string {
  const two = (n: number) => (n < 10 ? "0" : "") + n;
  return date.getFullYear() + "-" + two(date.getMonth() + 1) + "-" + two(date.getDate());
}

test("guest suggestions come from contacts and fill the address only", async () => {
  const { app, log } = await openCalendar();
  await app.press("id:calendar-new-event");
  await app.waitFor("id:event-composer");
  await app.type("id:event-guests-field", "an");
  await app.waitFor("id:event-guest-suggestions");
  await app.press("text:Ann Lee");
  await app.waitUntil(() => (app.value("id:event-guests-field") ?? "").includes("ann@example.com"));
  expect(app.value("id:event-guests-field")).not.toContain("Ann Lee");
  expect(writes(log)).toEqual([]);
});

test("Escape closes the guest suggestions first, then the editor", async () => {
  const { app } = await openCalendar();
  await app.press("id:calendar-new-event");
  await app.waitFor("id:event-composer");
  await app.type("id:event-guests-field", "an");
  await app.waitFor("id:event-guest-suggestions");
  await app.keyboard.press("escape");
  await app.waitFor("id:event-guest-suggestions", { state: "gone" });
  expect(app.shows("id:event-composer")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:event-composer", { state: "gone" });
});

test("Escape leaves the detail for the view it came from", async () => {
  const { app } = await openCalendar();
  await app.press("text:Design review");
  await app.waitFor("id:calendar-event-detail");
  await app.keyboard.press("escape");
  await app.waitFor("id:calendar-event-detail", { state: "gone" });
  expect(app.shows("id:calendar-week")).toBe(true);
});

test("the keyboard reaches an event and opens it with Return or Space", async () => {
  // Week: the event card is the page's last Tab stop, so Shift+Tab lands on it.
  const { app, log } = await openCalendar([EVENT, TOMORROW], "macos");
  await app.waitFor("text:Design review");
  await app.keyboard.press("shift+tab");
  await app.keyboard.press("enter");
  await app.waitFor("id:calendar-event-detail");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:calendar-event-detail"));
  // Agenda: a row opens with Space as well.
  await app.press("text:Agenda");
  await app.waitFor("text:Planning");
  await app.keyboard.press("shift+tab");
  await app.keyboard.press("space");
  await app.waitFor("id:calendar-event-detail");
  // Opening by keyboard moves nothing.
  expect(writes(log)).toEqual([]);
});

type Named = { label?: string | null; children?: Named[] | null };

/** The accessible name that starts with `title` in `node`. */
function cardName(node: Named | null | undefined, title: string): string | undefined {
  if (node?.label?.startsWith(title)) return node.label;
  for (const child of node?.children ?? []) {
    const name = cardName(child, title);
    if (name) return name;
  }
}

for (const [times, first, last] of [
  [["DTSTART;TZID=Europe/Berlin:20261105T170012", "DTEND;TZID=Europe/Berlin:20261105T174534"], "11-05T16:00", "11-05T16:45"],
  [["DTSTART;TZID=Europe/Berlin:20261105T170012", "DTEND;TZID=Europe/Berlin:20261105T170034"], "11-05T16:00", "11-05T16:00"],
  [["DTSTART;TZID=Europe/Berlin:20261105T170000", "DTEND:20261105T174500Z"], "11-05T16:00", "11-05T17:45"],
  [["DTSTART;TZID=America/Los_Angeles:20261101T014500", "DURATION:PT1H15M"], "11-01T08:45", "11-01T10:00"],
  [["DTSTART;TZID=America/Los_Angeles:20261101T014500", "DURATION:PT30M"], "11-01T08:45", "11-01T09:15"],
  [["DTSTART;TZID=America/Los_Angeles:20261101T014500"], "11-01T08:45", "11-01T09:45"],
  [["DTSTART;TZID=Europe/Berlin:20260329T024500", "DTEND;TZID=Europe/Berlin:20260329T031500"], "03-29T01:45", "03-29T02:15"],
] as const) {
  test("renaming a CalDAV event keeps " + times.join(" and "), async () => {
    const log: Call[] = [];
    const body = ["<response><href>/work/call.ics</href><calendar-data>BEGIN:VCALENDAR",
      "BEGIN:VEVENT", "UID:call", "SUMMARY:Interview", ...times, "END:VEVENT", "END:VCALENDAR</calendar-data></response>"].join("\r\n");
    const modules = backend(log, [], body);
    const start = new Date("2026-" + first + ":00Z");
    const end = new Date("2026-" + last + ":00Z");
    const app = await open("./testing/CalDavHarness.tsx", { modules, width: 1100, height: 800,
      clock: { time: start }, localeSettings: { hourCycle: "h23" } });
    await app.waitFor("id:calendar-view");
    await app.press("text:Week");
    // A card of a few seconds has no room for its title: find it by its name.
    const card = () => cardName(app.accessibility("id:calendar-week"), "Interview");
    await app.waitUntil(() => card() !== undefined);
    await app.press("label:" + card());
    await app.waitFor("id:event-date-text");
    expect(app.texts().some(t => t.includes(localTime(start)))).toBe(true);
    await app.press("id:event-edit");
    await app.waitFor("id:event-title-field");
    expect(app.value("id:event-start-time-field")).toBe(localTime(start));
    expect(app.value("id:event-end-time-field")).toBe(localTime(end));
    await app.type("id:event-title-field", "Renamed");
    expect(writes(log)).toEqual([]);
    await app.press("id:event-save-button");
    await app.waitUntil(() => writes(log).length > 0);
    expect(writes(log).length).toBe(1);
    const [update] = writes(log);
    expect(update.params.operation).toBe("update");
    const lines = String(update.params.body).split("\r\n");
    expect(lines.some(line => line.startsWith("SUMMARY:") && line.includes("Renamed"))).toBe(true);
    expect(lines.filter(line => /^(DTSTART|DTEND|DURATION)[:;]/.test(line))).toEqual(times);
  });
}

test("the date picker stays open until Escape or its button again", async () => {
  const { app } = await openCalendar([EVENT], "linux");
  const picker = "label:Next month";
  for (const close of [() => app.keyboard.press("escape"), () => app.press("id:calendar-date-picker")]) {
    await app.press("id:calendar-date-picker");
    // Past the popover's entrance: one press must not open it and close it again.
    await app.wait(300);
    expect(app.shows(picker)).toBe(true);
    await close();
    await app.waitFor(picker, { state: "gone" });
  }
});
