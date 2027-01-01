// The image viewer's spinner belongs to the load in flight: paging to a
// picture that is already here, or closing, while an attachment is still being
// read must not leave "Loading the image..." up when that read finally lands.
import { expect, open, test } from "nsh/test";
import { guardNative, openGuarded, type GuardedApp } from "../../testing/previewGuard";
import { CHART_PNG } from "./fixtures/sample";

test("paging away from a picture still loading shows the next one, not a spinner", async () => {
  const { app } = await openGuarded("./fixtures/ViewerApp.tsx", { width: 1000, height: 800, platform: "linux" });
  await app.press("id:open-viewer");
  await app.waitFor("text:Loading the image...");
  await app.press("label:Next image");
  await app.waitFor("id:image-viewer-picture");
  // Let the first picture's read land after the page moved on.
  await new Promise((r) => setTimeout(r, 500));
  await app.wait(50);
  expect(app.shows("text:Loading the image...")).toBe(false);
  expect(app.shows("id:image-viewer-picture")).toBe(true);
});

// The whole app: a message's own keys (Left goes back to the list) are live around the viewer.
async function openPicture(app: GuardedApp) {
  await app.press("text:Ada Lovelace");
  await app.keyboard.press("mod+shift+o");
  await app.press("id:attachment-toggle");
  await app.press("label:Open burndown.png");
  await app.waitFor("text:2 / 2");
}

test("the arrows and the zoom keys work as soon as a picture opens, and after a click on a button", async () => {
  const { app } = await openGuarded("../../shell/fixtures/WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
  await app.waitFor("text:Ada Lovelace");
  await openPicture(app);
  await app.keyboard.press("left");
  await app.waitFor("text:1 / 2");
  await app.waitFor("id:image-viewer-picture");
  const zoom = () => Number(app.texts().find((t) => /^\d+%$/.test(t))!.slice(0, -1));
  const fitted = zoom();
  await app.keyboard.press("-");
  await app.waitUntil(() => zoom() < fitted);
  await app.keyboard.press("0");
  await app.waitUntil(() => zoom() === fitted);
  await app.keyboard.press("shift+plus");
  await app.waitUntil(() => zoom() > fitted);
  // A clicked button leaves the arrows to the pictures.
  await app.press("label:Next image");
  await app.waitFor("text:2 / 2");
  await app.keyboard.press("right");
  await app.waitFor("text:1 / 2");
  await app.keyboard.press("escape");
  await app.waitFor("id:image-viewer", { state: "gone" });
  expect(app.shows("id:attachment-toggle")).toBe(true);
});

// Paging makes the dialog bind Escape again, so these press it without paging first.
const escapes: { when: string; keys: string[] }[] = [
  { when: "as soon as it opens", keys: [] },
  { when: "after zooming", keys: ["-", "0", "shift+plus"] },
];
for (const { when, keys } of escapes) {
  test(`Escape closes the picture ${when}, and the message stays`, async () => {
    const { app } = await openGuarded("../../shell/fixtures/WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
    await app.waitFor("text:Ada Lovelace");
    await openPicture(app);
    for (const key of keys) await app.keyboard.press(key);
    await app.keyboard.press("escape");
    await app.waitFor("id:image-viewer", { state: "gone" });
    expect(app.shows("id:attachment-toggle")).toBe(true);
  });
}

test("a draft in its own window keeps the keys typed there while a picture is open", async () => {
  const { app } = await openGuarded("../../shell/fixtures/WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("c");
  await app.press("id:compose-detach");
  await app.waitUntil(() => app.window("compose").state()?.focused === true);
  await openPicture(app);
  // A press on one of its controls gives the draft's window the keyboard back.
  await app.press("id:compose-send");
  await app.type("id:compose-subject", "Q");
  await app.waitUntil(() => app.window("compose").state()?.focused === true);
  for (const key of ["0", "-", "left"]) await app.keyboard.press(key);
  expect(app.value("id:compose-subject")).toBe("Q0-");
  expect(app.shows("text:2 / 2")).toBe(true);
});

test("Save as... in the viewer asks where, and says nothing when cancelled", async () => {
  const saved: unknown[] = [];
  const asked: any[] = [];
  let chosen: string | null = null;
  const guard = guardNative({ answers: { "Backend.saveAttachmentAs": (...args) => void saved.push(args) } });
  const app = await open("./fixtures/PreviewDark.tsx", {
    width: 1000, height: 900, platform: "linux",
    modules: { ...guard.modules, "nsh/desktop": { "FileDialog.saveFile": (options: any) => { asked.push(options); return chosen; } } },
  });
  await app.press("label:Burn-down chart");
  await app.waitFor("text:Image 1");
  await app.press("label:Save as...");
  await app.waitUntil(() => asked.length === 1);
  expect(asked[0].fileName).toBe("image-1.png");
  const buttons = () => app.layout("label:Open in another app...")!.x;
  const before = buttons();
  chosen = "/home/jane/Projects/Winter release/Reports for the review/chart.png";
  await app.press("label:Save as...");
  await app.waitFor("text:Saved chart.png to /home/jane/Projects/Winter release/Reports for the review");
  // A long folder does not push the buttons out of the dialog.
  expect(buttons()).toBe(before);
  expect(asked.length).toBe(2);
  expect(saved).toEqual([[chosen, CHART_PNG.split(",")[1]]]);
  guard.assertNoCalls();
});

test("the title, the buttons and the saved note stay in a short window", async () => {
  // 560: a 1280 x 800 screen at 125%. 360: the main window's least height.
  for (const height of [560, 360]) {
    const guard = guardNative({ answers: { "Backend.saveAttachmentAs": () => {} } });
    const chosen = "C:\\Users\\jane\\Projects\\Winter release\\Reports for the review\\The last round\\Charts\\chart.png";
    const app = await open("./fixtures/PreviewDark.tsx", {
      width: 1000, height, platform: "windows",
      modules: { ...guard.modules, "nsh/desktop": { "FileDialog.saveFile": () => chosen } },
    });
    await app.press("label:Burn-down chart");
    await app.waitFor("text:Image 1");
    await app.press("label:Save as...");
    await app.waitFor("id:image-viewer-status");
    const outside = ["text:Image 1", "label:Save as...", "id:image-viewer-status"].filter((selector) => {
      const at = app.layout(selector)!;
      return at.y < 0 || at.y + at.height > height;
    });
    expect([height, ...outside]).toEqual([height]);
    guard.assertNoCalls();
  }
});

test("Escape closes the dialog in the window it is pressed in, not the other window's", async () => {
  const { app } = await openGuarded("../../shell/fixtures/WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("c");
  await app.press("id:compose-detach");
  const draftFocused = () => app.window("compose").state()?.focused === true;
  await app.waitUntil(draftFocused);
  await app.type("id:compose-subject", "Q");
  // The draft's window: Escape asks about the changed draft, and again cancels the question.
  await app.keyboard.press("escape");
  await app.waitFor("text:Save this draft?");
  await app.keyboard.press("escape");
  await app.waitFor("text:Save this draft?", { state: "gone" });
  await app.keyboard.press("escape");
  await app.waitFor("text:Save this draft?");
  // The mail window, with the question still open in the other one: neither Escape here is its answer.
  await openPicture(app);
  await app.waitUntil(() => !draftFocused());
  await app.keyboard.press("escape");
  await app.waitFor("id:image-viewer", { state: "gone" });
  await app.keyboard.press("escape");
  await app.wait(300);
  expect(app.shows("text:Save this draft?")).toBe(true);
});
