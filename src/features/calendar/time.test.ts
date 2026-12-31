import { expect, test } from "nsh/test";
import { hourLabel } from "./time";

test("the hour rail reads 24-hour as it is and shortens a 12-hour clock's hours", () => {
  expect([0, 9, 12, 23].map((h) => hourLabel(h, "h23"))).toEqual(["00:00", "09:00", "12:00", "23:00"]);
  expect([0, 9, 12, 23].map((h) => hourLabel(h, "h12"))).toEqual(["12 AM", "9 AM", "12 PM", "11 PM"]);
});
