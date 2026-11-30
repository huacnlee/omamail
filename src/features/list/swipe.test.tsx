// A phone's message list (Row.tsx on ui's SwipeRow), headless at an iPhone's
// size on the synthetic whole-app fixture: a swipe toward the leading edge
// trashes the row, one toward the trailing edge toggles read, a short swipe
// springs home, and a long press starts ticking rows, whose actions move to
// the bottom toolbar. A desktop window keeps its rows as they were.
import { expect, open, test } from "nsh/test";
import { swipeOutcome } from "../../ui/SwipeRow";

const PHONE = { platform: "ios" as const, width: 402, height: 874, safeArea: { top: 59, bottom: 34 } };
const FIXTURE = "../../shell/fixtures/WholeApp.tsx";
type Opened = Awaited<ReturnType<typeof open>>;

/** The row showing Ada's message (m1, unread), found by its accessibility label. */
function adaLabel(app: Opened): string {
  for (let i = 0; i < 6; i++) {
    const name = String(app.accessibility(`id:message-row-${i}`)?.name ?? "");
    if (name.includes("Ada Lovelace")) return name;
  }
  return "";
}

test("a release runs a side's action past a third of the row, or when thrown", () => {
  expect(swipeOutcome(-150, 0, 400)).toBe("trailing");
  expect(swipeOutcome(150, 0, 400)).toBe("leading");
  expect(swipeOutcome(-60, 0, 400)).toBe(null);
  expect(swipeOutcome(-60, -900, 400)).toBe("trailing");
  // Thrown back the other way: no action.
  expect(swipeOutcome(-60, 900, 400)).toBe(null);
  expect(swipeOutcome(-150, 0, 0)).toBe(null);
});

test("a phone's swipe toward the leading edge trashes the row", async () => {
  const app = await open(FIXTURE, PHONE);
  await app.waitFor("text:Ada Lovelace");
  // No hover lane on a phone: its buttons were too small to touch.
  expect(app.shows("id:message-row-0-actions")).toBe(false);
  await app.drag("id:message-row-0", { x: -260 });
  await app.waitFor("text:Ada Lovelace", { state: "gone" });
});

test("a phone's swipe toward the trailing edge marks the row read, and again unread", async () => {
  const app = await open(FIXTURE, PHONE);
  await app.waitFor("text:Ada Lovelace");
  expect(adaLabel(app).startsWith("Unread")).toBe(true);
  await app.drag("id:message-row-0", { x: 260 });
  await app.waitUntil(() => adaLabel(app) !== "" && !adaLabel(app).startsWith("Unread"));
  // The row came home and is still listed.
  expect(app.shows("text:Ada Lovelace")).toBe(true);
  await app.drag("id:message-row-0", { x: 260 });
  await app.waitUntil(() => adaLabel(app).startsWith("Unread"));
});

test("a short swipe springs home and does nothing", async () => {
  const app = await open(FIXTURE, PHONE);
  await app.waitFor("text:Ada Lovelace");
  await app.drag("id:message-row-0", { x: -60 });
  expect(app.shows("text:Ada Lovelace")).toBe(true);
  expect(adaLabel(app).startsWith("Unread")).toBe(true);
});

test("a long press ticks the row; taps tick more; the toolbar has the actions; Done ends it", async () => {
  const app = await open(FIXTURE, PHONE);
  await app.waitFor("text:Ada Lovelace");
  await app.longPress("id:message-row-0");
  await app.waitFor("id:mobile-selection-toolbar");
  expect(app.accessibility("id:mobile-title")?.name).toBe("1 selected");
  expect(app.shows("id:mobile-refresh")).toBe(false);
  // The list draws no second selection bar of its own.
  expect(app.shows("text:Clear")).toBe(false);
  // While ticking, a tap ticks another row instead of opening it.
  await app.press("id:message-row-1");
  expect(app.accessibility("id:mobile-title")?.name).toBe("2 selected");
  expect(app.shows("id:mobile-back")).toBe(false);
  // The toolbar is a 44pt row; each action is drawn at least 34pt, as the bars' other buttons (hit slop makes up the rest).
  expect(app.layout("id:mobile-selection-toolbar")!.height >= 44).toBe(true);
  for (const id of ["archive", "trash", "read", "unread", "star"]) {
    expect(app.layout(`id:mobile-selection-${id}`)!.height >= 34).toBe(true);
  }
  await app.press("id:mobile-selection-done");
  await app.waitFor("id:mobile-selection-toolbar", { state: "gone" });
  expect(app.shows("id:mobile-refresh")).toBe(true);
});

test("the selection toolbar's Trash trashes every ticked row", async () => {
  const app = await open(FIXTURE, PHONE);
  await app.waitFor("text:Ada Lovelace");
  await app.longPress("id:message-row-0");
  await app.waitFor("id:mobile-selection-toolbar");
  await app.press("id:mobile-selection-trash");
  await app.waitFor("text:Ada Lovelace", { state: "gone" });
});

test("a desktop window keeps the hover lane and its own selection bar", async () => {
  const app = await open(FIXTURE, { platform: "linux", width: 1280, height: 800 });
  await app.waitFor("text:Ada Lovelace");
  expect(app.shows("id:message-row-0-swipe")).toBe(false);
  await app.hover("id:message-row-0");
  await app.waitFor("id:message-row-0-actions");
});

test("Back from a tapped message leaves the phone's list without a filled row; a key shows the cursor again", async () => {
  const app = await open(FIXTURE, PHONE);
  await app.waitFor("text:Ada Lovelace");
  await app.press("id:message-row-0");
  await app.waitFor("id:mobile-back");
  await app.press("id:mobile-back");
  await app.waitFor("id:mobile-back", { state: "gone" });
  await app.waitFor("id:message-row-0");
  // The cursor stays on the message just read, but after a tap a phone does
  // not draw it: the row is not drawn as selected.
  expect(app.accessibility("id:message-row-0")?.selected).toBe(false);
  // A hardware keyboard's key draws it again: x ticks the cursor's row and x
  // again unticks it, leaving the cursor's fill alone.
  await app.keyboard.press("x");
  await app.waitFor("id:mobile-selection-toolbar");
  await app.keyboard.press("x");
  await app.waitFor("id:mobile-selection-toolbar", { state: "gone" });
  await app.waitUntil(() => app.accessibility("id:message-row-0")?.selected === true);
});

test("a desktop window still fills the cursor's row after the reader closes", async () => {
  const app = await open(FIXTURE, { platform: "linux", width: 1280, height: 800 });
  await app.waitFor("text:Ada Lovelace");
  await app.press("id:message-row-0");
  await app.waitFor("id:reader-subject");
  await app.keyboard.press("escape");
  // The reader closed: only the cursor keeps the row's fill.
  await app.waitFor("id:reader-subject", { state: "gone" });
  expect(app.accessibility("id:message-row-0")?.selected).toBe(true);
});
