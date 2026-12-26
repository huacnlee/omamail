// The room a sheet leaves for the window buttons drawn over a hidden title
// bar, none where there are no buttons (a phone's form).
import { expect, test } from "nsh/test";
import { windowButtonsRoom } from "./Dialog";
import { scaled } from "./font";

/** The app's header, at the base size of the machine the test runs on. */
const HEADER = scaled(44);
const LINUX = { height: 36, left: 0, right: 138 };
const MACOS = { height: 36, left: 78, right: 0 };
const NONE = { height: 0, left: 0, right: 0 };

test("a sheet clears the header on the side that has the window buttons", () => {
  expect(windowButtonsRoom("right", false, LINUX)).toBe(HEADER);
  expect(windowButtonsRoom("left", false, LINUX)).toBe(0);
  expect(windowButtonsRoom("right", false, MACOS)).toBe(0);
  expect(windowButtonsRoom("left", false, MACOS)).toBe(HEADER);
  expect(windowButtonsRoom("bottom", false, LINUX)).toBe(0);
});

test("a sheet across the window clears the buttons at either end", () => {
  expect(windowButtonsRoom("right", true, LINUX)).toBe(HEADER);
  expect(windowButtonsRoom("right", true, MACOS)).toBe(HEADER);
});

test("without window buttons a sheet reaches the window's top edge", () => {
  expect(windowButtonsRoom("right", true, NONE)).toBe(0);
  // A hidden title bar on a desktop that draws no buttons (Omarchy).
  expect(windowButtonsRoom("right", false, { height: 36, left: 0, right: 0 })).toBe(0);
});
