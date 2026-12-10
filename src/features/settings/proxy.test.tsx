// Exercise the production Settings field with an in-memory settings backend.
import { expect, test } from "nsh/test";
import { assertGuarded, openGuarded } from "../../testing/previewGuard";

test("a proxy edit is applied only on Save and can be cleared after an error", async () => {
  const { app, guard } = await openGuarded("../accounts/fixtures/PreviewInk.tsx", { width: 1180, height: 800, platform: "linux" });
  const input = "id:settings-proxy";
  const save = "id:settings-save-proxy";
  const address = "http://127.0.0.1:7890";
  async function settings() {
    await app.press("id:preview-settings");
    await app.waitFor(input);
    await app.waitUntil(() => app.accessibility(input)?.disabled !== true);
  }
  await settings();
  await app.type(input, address);
  await app.press(save);
  await app.waitUntil(() => app.accessibility(save)?.disabled === true);
  await app.press("id:settings-back");
  await settings();
  expect(app.value(input)).toBe(address);
  await app.clear(input);
  await app.type(input, "invalid");
  await app.press(save);
  await app.waitFor("text:Enter a local HTTP proxy with a loopback IP address and port, such as http://127.0.0.1:7890.");
  await app.press("id:settings-back");
  await settings();
  expect(app.value(input)).toBe(address);
  await app.clear(input);
  await app.press(save);
  await app.waitUntil(() => app.accessibility(save)?.disabled === true);
  await app.press("id:settings-back");
  await settings();
  expect(app.value(input)).toBe("");
  assertGuarded(guard);
});
