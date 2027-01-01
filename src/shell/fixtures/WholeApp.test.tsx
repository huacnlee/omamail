// The whole-app fixture: it reaches no native module (headless, every export
// of omamail-native is a failing stand-in), and in each scene every control
// a screen reader meets has a name.
import { expect, test } from "nsh/test";
import { assertGuarded, openGuarded, type GuardedApp } from "../../testing/previewGuard";

const CONTROL = /button|link|checkbox|switch|tab|menuitem|textbox|combobox|slider/;

function unnamed(node: any, out: string[] = [], path = ""): string[] {
  if (!node) return out;
  if (node.role && CONTROL.test(node.role) && !String(node.name ?? "").trim()) out.push(path + " " + node.role);
  for (const child of node.children ?? []) unnamed(child, out, path + "/" + (child.role ?? ""));
  return out;
}

test("every scene names its controls and makes no native call", async () => {
  const { app, guard } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  const scenes: Array<[string, string[]]> = [
    ["mail", ["enter", "mod+shift+o"]],
    ["assistant", ["alt+g"]],
    ["compose", ["mod+shift+h", "c"]],
    ["calendar", ["mod+shift+h", "alt+c"]],
    ["settings", ["mod+shift+h", "mod+,"]],
  ];
  for (const [scene, keys] of scenes) {
    for (const key of keys) await app.keyboard.press(key);
    await app.wait(500);
    expect(scene + ": " + unnamed(app.accessibility()).join(", ")).toBe(scene + ": ");
  }
  await app.keyboard.press("mod+shift+h");
  await new Promise((r) => setTimeout(r, 300));
  assertGuarded(guard);
});

test("ui confirm() asks in the main window, and Cancel answers it", async () => {
  const { app, guard } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("mod+shift+k");
  await app.waitFor("text:Delete the synthetic draft?");
  expect(app.shows("id:confirm")).toBe(true);
  await app.press("id:confirm-cancel");
  await app.waitUntil(() => !app.shows("text:Delete the synthetic draft?"));
  assertGuarded(guard);
});

test("one column: the reader shows Back, and Back returns to the list", async () => {
  const { app, guard } = await openGuarded("./WholeApp.tsx", { width: 640, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("enter");
  await app.keyboard.press("mod+shift+o");
  await app.waitFor("id:reader-back");
  expect(app.shows("id:list-pane")).toBe(false);
  await app.press("id:reader-back");
  await app.waitUntil(() => !app.shows("id:reader-back"));
  await app.waitFor("text:Ada Lovelace");
  expect(app.shows("id:list-pane")).toBe(true);
  assertGuarded(guard);
});

test("one column: the message j reached is in view when Escape shows the list again", async () => {
  const { app } = await openGuarded("./WholeApp.tsx", { width: 640, height: 360, platform: "linux" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("enter");
  for (let i = 0; i < 5; i++) await app.keyboard.press("j");
  await app.keyboard.press("escape");
  await app.waitFor("id:reader-back", { state: "gone" });
  await app.waitUntil(() => {
    const [list, row] = [app.layout("id:message-list"), app.layout("text:Spanning tree poem")];
    return !!list && !!row && row.y >= list.y && row.y + row.height <= list.y + list.height;
  });
});

test("side by side: the reader has no Back", async () => {
  const { app, guard } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("enter");
  await app.keyboard.press("mod+shift+o");
  await app.waitFor("text:Planning for the winter release");
  expect(app.shows("id:reader-back")).toBe(false);
  assertGuarded(guard);
});

for (const width of [640, 900, 1280]) {
  test(`${width} wide: a notice leaves the open message's buttons free`, async () => {
    const { app } = await openGuarded("./WholeApp.tsx", { width, height: 800, platform: "linux" });
    await app.waitFor("text:Ada Lovelace");
    await app.keyboard.press("enter");
    await app.keyboard.press("mod+shift+o");
    await app.waitFor("id:reader-actions");
    await app.keyboard.press("s");
    await app.waitFor("text:Undo");
    await app.wait(300);
    const undo = app.layout("text:Undo")!;
    expect(undo.y + undo.height).toBeLessThanOrEqual(app.layout("id:reader-actions")!.y);
  });
}

test("the status line is 28 tall, holds the sidebar's toggle, and leaves the address to the sidebar", async () => {
  const { app, guard } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  await app.waitFor("id:status-sidebar-toggle");
  const bar = app.layout("id:status-bar")!;
  expect(Math.round(bar.height)).toBe(28);
  // The toggle sits inside the line, clear of the window's edge.
  const toggle = app.layout("id:status-sidebar-toggle")!;
  expect(toggle.y - bar.y).toBeGreaterThanOrEqual(3);
  expect(bar.y + bar.height - (toggle.y + toggle.height)).toBeGreaterThanOrEqual(3);
  // The address is the sidebar footer's, not repeated on the line.
  expect(app.shows("id:status-bar >> text:jane@example.com")).toBe(false);
  expect(app.shows("id:account-footer")).toBe(true);
  // Folding keeps the heading's space and the footer height, even with nested labels.
  const positions = () => ["label-Clients", "label-Clients/Northwind", "sidebar-calendar"].map(id => app.layout(`id:${id}`)!.y);
  const expanded = positions();
  const width = () => app.layout("id:mailbox-sidebar")!.width;
  const original = width();
  await app.press("id:status-sidebar-toggle");
  await app.waitUntil(() => app.accessibility("id:status-sidebar-toggle")?.name === "Show the sidebar");
  await app.waitUntil(() => width() === 44);
  expect(positions()).toEqual(expanded);
  expect(toggle.x + toggle.width / 2).toBe(22);
  await app.press("id:status-sidebar-toggle");
  await app.waitUntil(() => app.accessibility("id:status-sidebar-toggle")?.name === "Hide the sidebar");
  await app.waitUntil(() => width() === original);
  expect(positions()).toEqual(expanded);
  // Alt+A opens the account switcher from the sidebar's footer.
  await app.keyboard.press("alt+a");
  await app.waitFor("id:account-switcher");
  assertGuarded(guard);
});

// Widening again shows a pane as it was left, with anything still open in it.
for (const [what, open, shown] of [
  ["a message's menu", async (app: GuardedApp) => {
    await app.keyboard.press("enter");
    await app.rightClick("text:Grace Hopper");
  }, "text:Report spam"],
  ["a label's menu", async (app: GuardedApp) => {
    await app.keyboard.press("enter");
    await app.rightClick("text:Travel");
  }, "text:Rename..."],
] as const) {
  test(`${what} closes when the window narrows to the reader`, async () => {
    const { app } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
    await app.waitFor("text:Ada Lovelace");
    await open(app);
    await app.waitFor(shown);
    await app.setViewport(640, 800);
    await app.waitFor("id:reader-back");
    await app.setViewport(1280, 800);
    await app.waitFor("text:Travel");
    await app.waitFor(shown, { state: "gone" });
  });
}

test("one column: v opens Move to over the list, and Return moves the message", async () => {
  const { app } = await openGuarded("./WholeApp.tsx", { width: 640, height: 800, platform: "linux" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("enter");
  await app.keyboard.press("escape");
  await app.keyboard.press("v");
  await app.waitFor("id:move-picker-field");
  await app.type("id:move-picker-field", "rec");
  await app.keyboard.press("enter");
  await app.waitFor("text:Moved to Receipts");
});

test("a label name being typed stays when the window narrows", async () => {
  const { app } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
  await app.rightClick("text:Travel");
  await app.press("text:Rename...");
  await app.waitFor("id:label-name-field");
  await app.type("id:label-name-field", "s");
  await app.setViewport(640, 800);
  await app.waitFor("id:sidebar-pane", { state: "gone" });
  expect(app.shows("id:label-name-field")).toBe(true);
  expect(app.value("id:label-name-field")).toBe("Travels");
});

test("a picture hidden with the reader leaves the arrows to the list", async () => {
  const { app } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("enter");
  await app.keyboard.press("mod+shift+o");
  await app.waitFor("id:attachment-toggle");
  // Back on the list, the message still beside it.
  await app.keyboard.press("escape");
  await app.press("id:attachment-toggle");
  await app.press("label:Open burndown.png");
  await app.waitFor("id:image-viewer");
  await app.setViewport(640, 800);
  await app.waitFor("id:reader-pane", { state: "gone" });
  await app.keyboard.press("right");
  await app.waitFor("id:reader-back");
  expect(app.shows("id:image-viewer")).toBe(false);
});

test("a message's menu stays closed after leaving the reply it opened", async () => {
  const { app } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
  await app.waitFor("text:Grace Hopper");
  await app.rightClick("text:Grace Hopper");
  await app.press("role:menu >> text:Reply");
  await app.waitFor("id:compose-subject");
  await app.keyboard.press("escape");
  await app.waitFor("text:Katherine Johnson");
  await app.wait(300);
  expect(app.shows("role:menu")).toBe(false);
});

const LIST = "id:message-list >> ";
const ADA = LIST + "text:Ada Lovelace";
const GRACE = LIST + "text:Grace Hopper";
const MENU = "text:Report spam";

/** The cursor on Ada's message, the menu open on Grace's. */
async function openMenu() {
  const { app } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
  await app.waitFor(ADA);
  await app.keyboard.press("enter");
  await app.keyboard.press("escape");
  await app.rightClick(GRACE);
  await app.waitFor(MENU);
  return app;
}

for (const key of ["e", "d", "mod+backspace"]) {
  test(`${key} in a message's menu takes that message out of the list, not the cursor's`, async () => {
    const app = await openMenu();
    await app.keyboard.press(key);
    await app.waitFor(GRACE, { state: "gone" });
    await app.waitFor(MENU, { state: "gone" });
    expect(app.shows(ADA)).toBe(true);
    // Closed, the menu leaves the key to the list.
    await app.keyboard.press(key);
    await app.waitFor(ADA, { state: "gone" });
  });
}

test("a key whose row the menu lacks does not reach the cursor's message either", async () => {
  const app = await openMenu();
  await app.keyboard.press("escape");
  await app.waitFor(MENU, { state: "gone" });
  // Ada's unread, Grace's read: only Ada's menu has Mark as read.
  await app.keyboard.press("shift+u");
  await app.rightClick(GRACE);
  await app.waitFor("text:Mark as unread");
  await app.keyboard.press("shift+i");
  expect(app.shows(MENU)).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor(MENU, { state: "gone" });
  await app.rightClick(ADA);
  await app.waitFor("text:Mark as read");
});

test("v in a message's menu opens Move to for that message, ready to type in", async () => {
  const app = await openMenu();
  await app.keyboard.press("v");
  await app.waitFor("id:move-picker-field");
  await app.waitFor(MENU, { state: "gone" });
  await app.type("id:move-picker-field", "rec");
  await app.keyboard.press("enter");
  await app.waitFor(GRACE, { state: "gone" });
  expect(app.shows(ADA)).toBe(true);
});

for (const [what, open, shown] of [
  ["a question", async (app: GuardedApp) => {
    await app.keyboard.press("mod+shift+k");
  }, "id:confirm"],
  ["a label's name prompt", async (app: GuardedApp) => {
    await app.rightClick("text:Travel");
    await app.press("text:Rename...");
  }, "id:label-name-prompt"],
  ["Move to", async (app: GuardedApp) => {
    await app.keyboard.press("v");
  }, "id:move-picker"],
] as const) {
  test(`no shortcut acts on the mail behind ${what}, and they are back when it closes`, async () => {
    const { app } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
    await app.waitFor(ADA);
    // The cursor on Ada's message, back on the list.
    await app.keyboard.press("enter");
    await app.keyboard.press("escape");
    await open(app);
    await app.waitFor(shown);
    // Off a text field, which would keep the letters.
    await app.keyboard.press("tab");
    for (const key of ["e", "d", "mod+backspace"]) await app.keyboard.press(key);
    expect([app.shows(shown), app.shows(ADA)]).toEqual([true, true]);
    await app.keyboard.press("escape");
    await app.waitFor(shown, { state: "gone" });
    await app.keyboard.press("e");
    await app.waitFor(ADA, { state: "gone" });
  });
}

test("Ctrl+Enter does not send a draft that asks whether to save it", async () => {
  const { app } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
  await app.waitFor(ADA);
  await app.keyboard.press("c");
  await app.type("id:compose-subject", "Hello");
  await app.keyboard.press("escape");
  await app.waitFor("id:compose-exit-cancel");
  // An empty draft: a try to send says so.
  await app.keyboard.press("mod+enter");
  expect(app.shows("text:Write something before sending")).toBe(false);
  await app.press("id:compose-exit-cancel");
  await app.waitFor("id:compose-exit-cancel", { state: "gone" });
  await app.keyboard.press("mod+enter");
  await app.waitFor("text:Write something before sending");
});

test("a question in the mail window leaves a draft's own window its keys", async () => {
  const { app } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "linux" });
  await app.waitFor(ADA);
  await app.keyboard.press("c");
  await app.press("id:compose-detach");
  await app.waitUntil(() => app.window("compose").state()?.focused === true);
  await app.keyboard.press("mod+shift+k");
  await app.waitFor("id:confirm");
  await app.keyboard.press("mod+enter");
  await app.waitFor("text:Write something before sending");
});

test("on an iPhone the message scrolls under its bar, which stands above the home indicator", async () => {
  const safeArea = { top: 59, bottom: 34 };
  const { app, guard } = await openGuarded("./WholeApp.tsx", { width: 402, height: 874, platform: "ios", safeArea });
  await app.waitFor("text:Ada Lovelace");
  // The fixture starts in the Omarchy theme, whose bars stay in the layout.
  await app.keyboard.press("mod+shift+p");
  const bottom = (id: string) => {
    const box = app.layout(id)!;
    return Math.round(box.y + box.height);
  };
  await app.waitUntil(() => bottom("id:list-pane") === 874);
  expect(bottom("id:mobile-toolbar")).toBe(874 - safeArea.bottom);
  await app.keyboard.press("enter");
  await app.keyboard.press("mod+shift+o");
  await app.waitFor("id:reader-actions");
  await app.waitUntil(() => bottom("id:reader-actions") === 874 - safeArea.bottom);
  expect(app.layout("id:reader-actions")!.height >= 44).toBe(true);
  assertGuarded(guard);
});

test("Apple's look colors what has a kind: people in the list, sections of Settings", async () => {
  const { app, guard } = await openGuarded("./WholeApp.tsx", { width: 1120, height: 720, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  // The fixture starts in the Omarchy theme: no avatars, and Settings' rail has names only.
  expect(app.layout("id:message-row-0-avatar") ?? null).toBe(null);
  await app.keyboard.press("mod+shift+p");
  await app.waitFor("id:message-row-0-avatar");
  // The unread dot keeps its lane before the avatar, and the text starts after it.
  const avatar = app.layout("id:message-row-0-avatar")!;
  const dot = app.layout("id:message-row-0-dot")!;
  expect(dot.x + dot.width <= avatar.x).toBe(true);
  expect(app.layout("text:Ada Lovelace")!.x >= avatar.x + avatar.width).toBe(true);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-section-appearance");
  // Its rows are the same views in both looks, so what is typed in one outlives a change of theme.
  await app.type("id:settings-ai-model", "draft-model");
  const card = () => app.layout("id:settings-theme")!.x;
  const before = card();
  await app.press("id:settings-rail-appearance");
  await app.press("text:Omarchy");
  // Omarchy's rows start at the page's edge, not inside a card.
  await app.waitUntil(() => card() < before);
  expect(app.value("id:settings-ai-model")).toBe("draft-model");
  assertGuarded(guard);
});

test("a press on a message ends typing in the search field, so j moves the cursor", async () => {
  const { app, guard } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  await app.type("id:header-search", "mar");
  await app.press("id:message-row-1");
  await app.keyboard.press("j");
  await app.keyboard.press("x");
  await app.waitFor("text:1 selected");
  expect(app.value("id:header-search")).toBe("mar");
  assertGuarded(guard);
});

test("a mailbox opened while the search field is edited clears the field with the search", async () => {
  const { app, guard } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  await app.type("id:header-search", "mar");
  await app.keyboard.press("enter"); // the field keeps the keyboard
  await app.press("id:mailbox-inbox");
  await app.waitUntil(() => app.value("id:header-search") === "");
  assertGuarded(guard);
});

test("a click in the open message ends typing in the search field, so j moves on", async () => {
  const { app, guard } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  await app.keyboard.press("enter");
  await app.keyboard.press("mod+shift+o");
  await app.type("id:header-search", "mar");
  await app.drag("id:reader-pane", { x: 1, y: 0 }, { hold: 0 }); // a click: nothing there is pressable
  await app.keyboard.press("j");
  await app.wait(100);
  expect(app.value("id:header-search")).toBe("mar");
  assertGuarded(guard);
});

test("a press on a message ends typing to the assistant", async () => {
  const { app, guard } = await openGuarded("./WholeApp.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("text:Ada Lovelace");
  for (const key of ["enter", "mod+shift+o", "alt+g"]) await app.keyboard.press(key);
  await app.wait(500);
  await app.type("label:Message AI", "hi");
  await app.press("id:message-row-1");
  await app.keyboard.press("x");
  await app.waitFor("text:1 selected");
  expect(app.value("label:Message AI")).toBe("hi");
  assertGuarded(guard);
});
