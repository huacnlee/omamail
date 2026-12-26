import { expect, test } from "nsh/test";
import { displayTimeInput, parseTimeInput } from "./timeInput";

test("event entry accepts explicit AM/PM and preserves canonical HH:mm", () => {
  for (const [typed, canonical] of [
    ["12:00 AM", "00:00"], ["12:00 pm", "12:00"], ["3:05 PM", "15:05"],
    ["  9:05\u202fam  ", "09:05"], ["11:59PM", "23:59"],
    ["00:00", "00:00"], ["03:05", "03:05"], ["15:05", "15:05"], ["23:59", "23:59"],
  ]) expect(parseTimeInput(typed)).toBe(canonical);
});

test("incomplete, ambiguous and overflow clocks cannot become valid event times", () => {
  for (const typed of ["", "3", "3:", "3:0", "3:05", "24:00", "12:60", "0:30 AM", "13:00 PM",
    "12:00 XX", "3:05 PM junk", "03:05:00", "3:05:00 PM"]) {
    expect(parseTimeInput(typed)).toBe(null);
    expect(displayTimeInput(typed, "h12")).toBe(typed);
  }
});

test("canonical entry clocks display locally without changing their wall time", () => {
  for (const [canonical, label] of [["00:00", "12:00 AM"], ["12:00", "12:00 PM"],
    ["15:05", "3:05 PM"], ["23:59", "11:59 PM"]]) {
    expect(displayTimeInput(canonical, "h12")).toBe(label);
    expect(displayTimeInput(canonical, "h23")).toBe(canonical);
  }
});
