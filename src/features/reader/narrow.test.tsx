// The reader at a phone's width (an iPhone's 402 x 874 points, base size 16):
// the action bar keeps its answers and filing in view and moves the rest to a
// menu, the header wraps inside the page, and a body wider than the phone
// (a 900pt picture, a table of six columns, a long URL, a preformatted line)
// stays inside it. Synthetic fixture (fixtures/sample.ts narrowPreviewResource),
// under the preview guard.
import { expect, test } from "nsh/test";
import { assertGuarded, openGuarded } from "../../testing/previewGuard";
import { NARROW_SUBJECT } from "./fixtures/sample";

type Box = { x: number; y: number; width: number; height: number; clipped: boolean };
type Laid = { layout(selector: string): Box | null };

const PHONE = { platform: "ios" as const, width: 402, height: 874 };

/** Wholly inside `outer` across: no part runs past its sides. */
function across(app: Laid, selector: string, outer: string) {
  const a = app.layout(selector);
  const b = app.layout(outer);
  const fits = !!a && !!b && a.x >= b.x - 0.5 && a.x + a.width <= b.x + b.width + 0.5;
  expect(fits ? "ok" : selector + " runs past " + outer + " " + JSON.stringify([a, b])).toBe("ok");
}

function unclipped(app: Laid, selector: string) {
  const at = app.layout(selector);
  expect(at === null ? selector + " missing" : at.clipped ? selector + " clipped" : "ok").toBe("ok");
}

for (const palette of ["paper", "ink"] as const) {
  test(`the reader fits a phone's width (${palette})`, async () => {
    const storage = { "preview.palette": palette, "preview.base": "16", "preview.narrow": "1" };
    const { app, guard } = await openGuarded("./fixtures/Preview.tsx", { ...PHONE, storage });
    await app.waitFor("text:" + NARROW_SUBJECT);
    const page = "id:messageBodyScroller";

    // The bar: every action in view inside it, the mode switch in the menu.
    const bar = app.layout("id:reader-actions")!;
    expect(bar.width <= PHONE.width + 0.5).toBe(true);
    for (const label of ["Reply", "Reply all", "Forward", "Archive", "Move to...", "Move to trash", "More actions"]) {
      unclipped(app, "label:" + label);
      across(app, "label:" + label, "id:reader-actions");
    }
    expect(app.shows("id:reader-mode")).toBe(false);

    // Folded, the recipients and time are one line inside the page.
    across(app, "id:reader-recipients", page);
    // Opened, the header wraps inside the page: the subject, the sender's long
    // address, the recipients (clamped, with their Show all), the time.
    await app.press("id:reader-details");
    await app.waitFor("id:reader-to");
    for (const id of ["reader-subject", "reader-from", "reader-to", "reader-cc", "reader-time", "reader-star"]) across(app, "id:" + id, page);
    expect(app.layout("id:reader-subject")!.height > 40).toBe(true);
    expect(app.shows("id:reader-to-more")).toBe(true);

    // The body, with its 900pt picture and six-column table: inside the page.
    across(app, "id:message-body", page);

    // The menu holds how to show the message and the browser.
    await app.press("id:reader-more");
    await app.waitFor("id:reader-mode-plain");
    await app.press("id:reader-mode-plain");
    await app.waitFor("text:Hi all, the numbers from this week's nightly builds are below.");
    across(app, "id:message-body", page);

    // The attachments: long names stay in their rows, inside the page.
    await app.press("id:attachment-toggle");
    await app.waitFor("label:Open winter-release-plan-final-review-2026-11-27.pdf");
    across(app, "id:attachments", page);
    for (const label of ["Open winter-release-plan-final-review-2026-11-27.pdf", "Open nightly-crash-report.csv"]) across(app, "label:" + label, "id:attachments");
    // Phones have no save dialog, so they are not offered one.
    expect(app.shows("label:Save nightly-crash-report.csv as...")).toBe(false);
    assertGuarded(guard);
  });
}

test("a narrow desktop window takes the compact bar; a wide one keeps the whole bar", async () => {
  const storage = { "preview.palette": "ink", "preview.base": "14", "preview.narrow": "1" };
  const { app, guard } = await openGuarded("./fixtures/Preview.tsx", { width: 460, height: 800, storage });
  await app.waitFor("text:" + NARROW_SUBJECT);
  expect(app.shows("id:reader-more")).toBe(true);
  expect(app.shows("id:reader-mode")).toBe(false);
  across(app, "label:More actions", "id:reader-actions");
  await app.setViewport(1000, 800);
  await app.waitFor("id:reader-mode");
  expect(app.shows("id:reader-more")).toBe(false);
  assertGuarded(guard);
});
