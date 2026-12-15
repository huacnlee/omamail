// Compose at a phone's width (iPhone 17e, 402 × 874pt) and in a narrow
// desktop window: nothing runs past the edge, Send stays on screen, the
// Cc / Bcc / Reply-To toggles move under To so the recipients keep the
// line, and a phone shows no key hints. The wide layout keeps them beside To.
import { expect, open, test } from "nsh/test";
import { assertGuarded, openGuarded } from "../../testing/previewGuard";

type App = Awaited<ReturnType<typeof open>>;

const IDS = [
  "compose-back", "compose-title", "compose-discard", "compose-send",
  "compose-from", "compose-to", "compose-cc", "compose-subject", "compose-body",
  "compose-contacts", "compose-show-bcc", "compose-show-reply-to", "compose-attach",
];

function insideWidth(app: App, width: number) {
  const out: string[] = [];
  for (const id of IDS) {
    const box = app.layout(`id:${id}`);
    if (!box) {
      out.push(`${id}: missing`);
      continue;
    }
    if (box.x < -0.5 || box.x + box.width > width + 0.5) out.push(`${id}: x=${box.x} w=${box.width}`);
  }
  expect(out).toEqual([]);
}

for (const [name, platform, base] of [["iPhone", "ios", "16"], ["narrow desktop window", "macos", "14"]] as const) {
  test(`compose fits a ${name} at 402pt`, async () => {
    const { app, guard } = await openGuarded("./fixtures/Preview.tsx", {
      platform,
      width: 402,
      height: 874,
      storage: { "preview.palette": "ink", "preview.base": base },
    });
    await app.waitFor("Quarterly review");
    await app.waitUntil(() => app.layout("id:compose-show-bcc") !== null);
    insideWidth(app, 402);

    // Send is on screen and pressable.
    const send = app.layout("id:compose-send")!;
    expect(send.width).toBeGreaterThan(0);
    if (platform === "ios") expect(send.height).toBeGreaterThanOrEqual(44);

    // The toggles sit under To, which keeps all but the contacts button's width.
    const to = app.layout("id:compose-to")!;
    const bcc = app.layout("id:compose-show-bcc")!;
    expect(bcc.y).toBeGreaterThanOrEqual(to.y + to.height);
    const subject = app.layout("id:compose-subject")!;
    expect(to.width).toBeGreaterThan(subject.width * 0.75);

    // The contacts popover fits the screen.
    await app.press("id:compose-contacts");
    await app.waitFor("id:compose-contacts-search");
    const search = app.layout("id:compose-contacts-search")!;
    expect(search.x).toBeGreaterThanOrEqual(0);
    expect(search.x + search.width).toBeLessThanOrEqual(402);
    // Escape closes it: on a phone the popover covers its own trigger.
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.layout("id:compose-contacts-search") === null);

    // A chord means nothing on a touch screen.
    expect(app.layout("id:compose-send-hint") !== null).toBe(platform !== "ios");
    assertGuarded(guard);
  });
}

test("a wide window keeps the toggles beside To", async () => {
  const { app, guard } = await openGuarded("./fixtures/Preview.tsx", {
    width: 900,
    height: 700,
    storage: { "preview.palette": "ink", "preview.base": "14" },
  });
  await app.waitFor("Quarterly review");
  const to = app.layout("id:compose-to")!;
  const bcc = app.layout("id:compose-show-bcc")!;
  expect(bcc.x).toBeGreaterThan(to.x + to.width - 0.5);
  expect(bcc.y).toBeLessThan(to.y + to.height);
  assertGuarded(guard);
});
