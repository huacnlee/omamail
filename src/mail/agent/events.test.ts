import { expect, test } from "nsh/test";
import { defaultHourCycle, setDefaultHourCycle } from "../calendar/format";
import { eventPrefill, suggestionWhen } from "./events";

const NOW = new Date(2026, 9, 22).getTime();

test("suggested event clocks distinguish midnight, noon and afternoon in either hour cycle", () => {
  for (const [hour, twelve, twentyFour] of [[0, "12:05 AM", "00:05"], [12, "12:05 PM", "12:05"], [15, "3:05 PM", "15:05"]] as const) {
    const suggestion = { startMs: new Date(2026, 9, 22, hour, 5).getTime() };
    expect(suggestionWhen(suggestion, NOW, "h12")).toBe("Thu 22 Oct, " + twelve);
    expect(suggestionWhen(suggestion, NOW, "h23")).toBe("Thu 22 Oct, " + twentyFour);
  }
});

test("suggested event ranges keep dates, exclusive all-day ends and the source values", () => {
  const suggestion = {
    startMs: new Date(2026, 9, 22, 23, 30).getTime(),
    endMs: new Date(2026, 9, 23, 0, 15).getTime(),
    notes: "Keep 23:30 in the original notes.",
  };
  const before = JSON.stringify(suggestion);
  expect(suggestionWhen(suggestion, NOW, "h12")).toBe("Thu 22 Oct, 11:30 PM – Fri 23 Oct, 12:15 AM");
  expect(suggestionWhen(suggestion, NOW, "h23")).toBe("Thu 22 Oct, 23:30 – Fri 23 Oct, 00:15");
  expect(suggestionWhen({ ...suggestion, endMs: new Date(2026, 9, 22, 23, 45).getTime() }, NOW, "h12")).toBe("Thu 22 Oct, 11:30 PM–11:45 PM");
  expect(suggestionWhen(suggestion, new Date(2027, 0, 1).getTime(), "h12")).toBe("Thu 22 Oct 2026, 11:30 PM – Fri 23 Oct 2026, 12:15 AM");
  expect(JSON.stringify(suggestion)).toBe(before);
  for (const cycle of ["h12", "h23"] as const) {
    expect(suggestionWhen({ startMs: NOW, endMs: new Date(2026, 9, 23).getTime(), allDay: true }, NOW, cycle)).toBe("Thu 22 Oct (all day)");
    expect(suggestionWhen({ startMs: NOW, endMs: new Date(2026, 9, 24).getTime(), allDay: true }, NOW, cycle)).toBe("Thu 22 Oct – Fri 23 Oct (all day)");
  }
});

test("changing the display cycle does not localize event-prefill notes or alter timestamps", () => {
  const suggestion = {
    title: "Late meeting", startMs: new Date(2026, 9, 22, 23, 30).getTime(),
    endMs: new Date(2026, 9, 23, 0, 15).getTime(), notes: "Keep 23:30.",
  };
  const before = JSON.stringify(suggestion);
  const previous = defaultHourCycle();
  try {
    setDefaultHourCycle("h23");
    const canonical = eventPrefill(suggestion, "owner@example.test");
    setDefaultHourCycle("h12");
    expect(suggestionWhen(suggestion, NOW, "h12")).toBe("Thu 22 Oct, 11:30 PM – Fri 23 Oct, 12:15 AM");
    expect(eventPrefill(suggestion, "owner@example.test")).toEqual(canonical);
    const year = new Date().getFullYear() === 2026 ? "" : " 2026";
    expect(canonical.description).toBe("Keep 23:30.\n\nThe message has it ending Fri 23 Oct" + year + ", 00:15.");
    expect(canonical.startMs).toBe(suggestion.startMs);
    expect(canonical.endMs).toBe(new Date(2026, 9, 22, 23, 59).getTime());
    expect(JSON.stringify(suggestion)).toBe(before);
  } finally {
    setDefaultHourCycle(previous);
  }
});
