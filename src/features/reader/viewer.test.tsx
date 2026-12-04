// The image viewer's spinner belongs to the load in flight: paging to a
// picture that is already here, or closing, while an attachment is still being
// read must not leave "Loading the image..." up when that read finally lands.
import { expect, test } from "nsh/test";
import { openGuarded } from "../../testing/previewGuard";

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
