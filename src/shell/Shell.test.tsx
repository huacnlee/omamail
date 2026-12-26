// The window end to end, on a stand-in backend: where it starts, the
// shortcut sheet, the sidebar's stored fold, and the compact layout.
import { expect, open, test } from "nsh/test";

const registry = (accounts: Array<{ email: string; provider: string; label?: string }>) => ({
  result: { revision: "r1", registry: { version: 1, accounts, activeId: "" } },
});

const written: Record<string, string> = {};

function backend(accounts: Array<{ email: string; provider: string; label?: string }>, windowFile: string | null = null, launchMailto: string | null = null) {
  for (const key of Object.keys(written)) delete written[key];
  return {
    "omamail-native": {
      "Backend.request": (method: string) => (method === "accounts.read" ? registry(accounts) : { result: null }),
      "Backend.nextEvent": () => null,
      "Backend.shutdown": () => undefined,
      "Backend.os": () => "linux",
      "InboxWorkspace.supported": false,
      "Backend.launchMailto": launchMailto,
      "Backend.readConfig": (name: string) => {
        if (name === "analytics.json") return "false";
        return written[name] ?? (name === "window.json" ? windowFile : null);
      },
      "Backend.writeConfig": (name: string, text: string) => {
        written[name] = text;
      },
    },
  };
}

const JANE = [{ email: "jane@example.com", provider: "imap", label: "Jane" }];

test("a saved account opens on the mail, named in the sidebar's footer", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 1280, height: 820 });
  await app.waitFor("status-bar");
  await app.waitFor("id:account-footer");
  expect(app.shows("label:Search mail")).toBe(true);
  expect(app.shows("id:sidebar-pane")).toBe(true);
  // The switcher's trigger says what it is and what it opens; the status line does not repeat the address.
  expect(app.accessibility("id:account-footer")?.name).toBe("Jane. Switch account...");
  expect(app.shows("id:status-bar >> text:jane@example.com")).toBe(false);
});

test("? opens the keyboard reference and Escape closes it", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 1280, height: 820 });
  await app.waitFor("id:account-footer");
  await app.keyboard.press("shift+/");
  await app.waitFor("text:Keyboard shortcuts");
  expect(app.shows("text:Toggle all keybindings")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("text:Keyboard shortcuts", { state: "gone" });
});

for (const source of ["shortcut", "bar"]) {
  test("a failed shortcut preparation leaves only the bar drop-down active on launch from " + source, async () => {
    const calls: Array<boolean | null> = [];
    const app = await open("../../App.tsx", {
      width: 1280, height: 820, platform: "linux",
      storage: { "omamail.settings": JSON.stringify({ openOnShortcut: "Drop-down", openOnClick: "Drop-down" }) },
      modules: {
        "omamail-native": {
          ...backend(JANE)["omamail-native"],
          "MailClient.migrateLegacy": false,
          "MailClient.status": "default",
          "InboxWorkspace.supported": true,
          "InboxWorkspace.launchSource": source,
          "InboxWorkspace.prepareShortcut": () => { throw new Error("bindings_custom"); },
          "InboxWorkspace.present": (mode: boolean | null) => {
            calls.push(mode);
            return mode ? "shown" : "window";
          },
        },
      },
    });
    await app.waitUntil(() => calls.length > 0);
    expect(calls).toEqual([source === "bar"]);
  });
}

test("a standalone reopen restores a minimized regular window on Hyprland", async () => {
  const modules = backend(JANE);
  modules["omamail-native"]["InboxWorkspace.supported"] = true;
  const app = await open("./fixtures/LaunchApp.tsx", { modules, platform: "linux" });
  await app.waitFor("id:launch-count");
  const main = app.window("main");
  await main.pressClose();
  expect(main.state()?.minimized).toBe(true);
  await app.reopen();
  await app.waitUntil(() => main.state()?.visible === true);
});

test("a standalone reopen reveals a dismissed drop-down without requesting another toggle", async () => {
  const calls: Array<boolean | null> = [];
  let hidden = false;
  const app = await open("../../App.tsx", {
    width: 1280, height: 820, platform: "linux",
    storage: { "omamail.settings": JSON.stringify({ openOnClick: "Drop-down" }) },
    modules: {
      "omamail-native": {
        ...backend(JANE)["omamail-native"],
        "MailClient.migrateLegacy": false,
        "InboxWorkspace.supported": true,
        "InboxWorkspace.launchSource": "bar",
        "InboxWorkspace.present": (mode: boolean | null) => {
          calls.push(mode);
          return "shown";
        },
        "InboxWorkspace.hide": () => { hidden = true; return true; },
      },
    },
  });
  await app.waitFor("id:account-footer");
  await app.waitUntil(() => calls.length > 0);
  expect(calls).toEqual([true]);
  await app.keyboard.press("escape");
  await app.waitUntil(() => hidden);
  await app.reopen();
  await app.waitUntil(() => calls.length > 1);
  expect(calls).toEqual([true, null]);
});

test("Escape keeps the inbox open when Hyprland cannot hide the drop-down", async () => {
  let present = false;
  let dismissals = 0;
  const account = backend(JANE);
  const app = await open("./fixtures/DropDownApp.tsx", {
    modules: {
      "omamail-native": {
        ...account["omamail-native"],
        "InboxWorkspace.supported": true,
        "InboxWorkspace.present": () => {
          present = true;
          return "shown";
        },
        "InboxWorkspace.hide": () => {
          if (++dismissals === 1) throw new Error("workspace_unavailable");
          return true;
        },
      },
    },
  });
  await app.waitFor("text:jane@example.com");
  await app.waitUntil(() => present);
  await app.keyboard.press("escape");
  await app.waitFor("text:Could not hide the drop-down");
  expect(app.shows("text:jane@example.com")).toBe(true);

  // The next Escape dismisses the error notice before reaching the inbox.
  await app.keyboard.press("escape");
  await app.waitFor("text:Could not hide the drop-down", { state: "gone" });
  await app.keyboard.press("escape");
  await app.waitUntil(() => dismissals === 2);
  expect(app.shows("text:jane@example.com")).toBe(true);
});

test("a later inbox launch waits for Escape to hide the drop-down", async () => {
  const ordered: string[] = [];
  const account = backend(JANE);
  let visible = false;
  const app = await open("./fixtures/DropDownApp.tsx", {
    modules: {
      "omamail-native": {
        ...account["omamail-native"],
        "InboxWorkspace.supported": true,
        "InboxWorkspace.present": () => {
          visible = !visible;
          ordered.push(visible ? "shown" : "hidden");
          return visible ? "shown" : "hidden";
        },
        "InboxWorkspace.hide": async () => {
          ordered.push("hide started");
          await new Promise((resolve) => setTimeout(resolve, 100));
          visible = false;
          ordered.push("hide finished");
          return true;
        },
      },
    },
  });
  await app.waitFor("text:jane@example.com");
  await app.waitUntil(() => ordered.includes("shown"));
  await app.press("id:drop-down-reopen");
  await app.waitUntil(() => ordered.length === 4);
  expect(ordered).toEqual(["shown", "hide started", "hide finished", "shown"]);
});

test("minimizing after an incomplete Window transition preserves the retry", async () => {
  const calls: string[] = [];
  let attempts = 0;
  const account = backend(JANE);
  const app = await open("./fixtures/DropDownApp.tsx", {
    modules: {
      "omamail-native": {
        ...account["omamail-native"],
        "InboxWorkspace.supported": true,
        "InboxWorkspace.present": (dropDown: boolean) => {
          calls.push(dropDown ? "show" : "window");
          if (dropDown) return "shown";
          if (++attempts === 1) throw new Error("workspace_unavailable");
          return "window";
        },
        "InboxWorkspace.hide": () => {
          calls.push("minimize");
          // Omamail already moved out of the special workspace on attempt 1.
          return false;
        },
      },
    },
  });
  await app.waitFor("text:jane@example.com");
  await app.waitUntil(() => calls.includes("show"));
  await app.press("id:drop-down-window-retry");
  await app.waitUntil(() => calls.length === 4);
  expect(calls).toEqual(["show", "window", "minimize", "window"]);
});

test("a confirmed link waits for the switch from Window to Drop-down", async () => {
  const links: string[] = [];
  const app = await open("./fixtures/DropDownApp.tsx", {
    modules: {
      "omamail-native": {
        ...backend(JANE)["omamail-native"],
        "InboxWorkspace.supported": true,
        "InboxWorkspace.present": (dropDown: boolean) => dropDown ? "shown" : "window",
        "InboxWorkspace.openLink": (url: string) => { links.push(url); return true; },
      },
    },
  });
  await app.waitFor("text:jane@example.com");
  await app.press("id:drop-down-link-during-show");
  await app.waitFor("text:Link opened");
  expect(app.openedUrls()).toEqual([]);
  expect(links).toEqual(["https://example.org/"]);
});

test("quit recovers a link after the compositor failed to report the initial move", async () => {
  let released = false;
  const app = await open("./fixtures/DropDownApp.tsx", {
    platform: "linux",
    modules: {
      "omamail-native": {
        ...backend(JANE)["omamail-native"],
        "InboxWorkspace.supported": true,
        "InboxWorkspace.present": () => { throw new Error("workspace_unavailable"); },
        "InboxWorkspace.openLink": true,
        "InboxWorkspace.release": () => { released = true; return true; },
      },
    },
  });
  await app.waitFor("text:jane@example.com");
  await app.press("id:drop-down-system-browser");
  await app.waitFor("text:Link opened");
  expect(app.openedUrls()).toEqual([]);
  await app.window("main").pressClose();
  await app.waitFor("text:Release finished");
  expect(released).toBe(true);
});

test("a dismissed inbox does not delegate its pending link to the system browser", async () => {
  const account = backend(JANE);
  let presented = false;
  const app = await open("./fixtures/DropDownApp.tsx", {
    modules: {
      "omamail-native": {
        ...account["omamail-native"],
        "InboxWorkspace.supported": true,
        "InboxWorkspace.present": () => {
          presented = true;
          return "shown";
        },
        "InboxWorkspace.openLink": async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return false;
        },
        "InboxWorkspace.hide": async () => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return true;
        },
      },
    },
  });
  await app.waitUntil(() => presented);
  await app.press("id:drop-down-system-browser");
  await app.waitFor("text:Link opened");
  await app.press("id:drop-down-cancel-fallback");
  await app.waitFor("text:Link skipped");
  expect(app.openedUrls()).toEqual(["https://example.org/"]);
});

test("closing the keyboard reference hands the focus back", async () => {
  // Headless runs keep no keyboard focus; run with --target macos to see it.
  const app = await open("./fixtures/FocusApp.tsx", { platform: "linux", width: 1000, height: 700 });
  await app.waitFor("text:Probe");
  await app.press("probe");
  const real = app.shows("text:probe has focus");
  for (const close of ["escape", "button"]) {
    await app.keyboard.press("shift+/");
    await app.waitFor("text:Keyboard shortcuts");
    if (close === "escape") await app.keyboard.press("escape");
    else await app.press("shortcut-help-close");
    await app.waitFor("text:Keyboard shortcuts", { state: "gone" });
    if (real) await app.waitFor("text:probe has focus");
  }
});

test("j and k scroll the keyboard reference; the arrows are the panel's own", async () => {
  const app = await open("./fixtures/FocusApp.tsx", { platform: "linux", width: 1000, height: 700 });
  await app.waitFor("text:Probe");
  await app.press("probe");
  const real = app.shows("text:probe has focus");
  await app.keyboard.press("shift+/");
  await app.waitFor("text:Keyboard shortcuts");
  const top = () => app.layout("text:Moving")?.y ?? 0;
  const start = top();
  await app.keyboard.press("j");
  await app.waitUntil(() => top() < start);
  const afterJ = top();
  await app.keyboard.press("shift+j");
  await app.waitUntil(() => top() < afterJ);
  const afterShiftJ = top();
  await app.keyboard.press("k");
  await app.waitUntil(() => top() > afterShiftJ);
  if (real) {
    // Bound by the app as well, an arrow would scroll twice or not at all.
    const before = top();
    await app.keyboard.press("down");
    await app.waitUntil(() => top() < before);
    await app.wait(400);
    expect(Math.round(before - top())).toBe(40);
  }
  await app.keyboard.press("escape");
  await app.waitFor("text:Keyboard shortcuts", { state: "gone" });
});

type Opened = Awaited<ReturnType<typeof open>>;

/** The status line's sidebar toggle, by what a screen reader says. */
function toggleName(app: Opened): string {
  return String(app.accessibility("id:status-sidebar-toggle")?.name ?? "");
}

/** Every accessible name under a node. */
function names(node: any, out: string[] = []): string[] {
  if (!node) return out;
  if (node.name) out.push(String(node.name));
  for (const child of node.children ?? []) names(child, out);
  return out;
}

test("[ folds the sidebar and the fold is stored in window.json", async () => {
  const app = await open("../../App.tsx", {
    modules: backend(JANE, JSON.stringify({ bodyMode: "original", collapsedFolders: ["Archive"], calendarsShown: true })),
    width: 1280,
    height: 820,
  });
  await app.waitFor("id:account-footer");
  await app.waitFor("id:status-sidebar-toggle");
  expect(toggleName(app)).toBe("Hide the sidebar");
  // A ghost action, not a stuck wash: no selected state at rest.
  expect(app.accessibility("id:status-sidebar-toggle")?.selected).toBe(false);
  await app.keyboard.press("[");
  await app.waitUntil(() => toggleName(app) === "Show the sidebar");
  await app.waitUntil(() => JSON.parse(written["window.json"] ?? "{}").sidebarCollapsed === true);
  const file = JSON.parse(written["window.json"]);
  expect(file.bodyMode).toBe("original");
  expect(file.collapsedFolders).toEqual(["Archive"]);
  expect(file.calendarsShown).toBe(true);
});

test("a stored fold opens the window folded", async () => {
  const app = await open("../../App.tsx", {
    modules: backend(JANE, JSON.stringify({ sidebarCollapsed: true })),
    width: 1280,
    height: 820,
  });
  await app.waitFor("id:account-footer");
  await app.waitFor("id:status-sidebar-toggle");
  expect(toggleName(app)).toBe("Show the sidebar");
});

test("the sidebar toggle's one home is the status line: pressing it folds, the header has none", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 1280, height: 820 });
  await app.waitFor("id:status-sidebar-toggle");
  expect(names(app.accessibility("id:status-bar")).filter((n) => /sidebar/i.test(n))).toEqual(["Hide the sidebar"]);
  expect(app.shows("id:header-sidebar-toggle")).toBe(false);
  await app.press("id:status-sidebar-toggle");
  await app.waitUntil(() => toggleName(app) === "Show the sidebar");
  await app.press("id:status-sidebar-toggle");
  await app.waitUntil(() => toggleName(app) === "Hide the sidebar");
});

test("a narrow window drops the sidebar and its switch", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 700, height: 800, platform: "linux" });
  await app.waitFor("text:jane@example.com");
  expect(app.shows("id:sidebar-pane")).toBe(false);
  expect(app.shows("label:Hide the sidebar")).toBe(false);
  expect(app.shows("id:status-sidebar-toggle")).toBe(false);
  // The address is on the status line, and Alt+A opens one switcher from it
  // (the hidden sidebar's footer holds none: a second field would be ambiguous).
  expect(app.shows("id:status-account")).toBe(true);
  await app.keyboard.press("alt+a");
  await app.waitFor("id:account-switcher-field");
  expect(app.accessibility("id:status-account")?.selected).toBe(true);
});

test("no account sends the window to setup", async () => {
  const app = await open("../../App.tsx", { modules: backend([]), width: 1280, height: 820 });
  await app.waitFor("status-bar");
  await app.waitFor("text:No mailbox");
  expect(app.shows("label:Search mail")).toBe(false);
});

test("j in the app menu walks the menu, not the list", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 1280, height: 820 });
  await app.waitFor("id:account-footer");
  await app.press("id:app-menu-button");
  await app.waitFor("id:app-menu-inbox");
  await app.keyboard.press("j");
  expect(app.accessibility("id:app-menu-inbox")?.selected).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:app-menu-inbox", { state: "gone" });
});

test("a compact window carries the mailbox tabs above the list", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 700, height: 800, platform: "linux" });
  await app.waitFor("text:jane@example.com");
  expect(app.shows("id:list-pane")).toBe(true);
  expect(app.texts().includes("Inbox")).toBe(true);
});


test("a launch with a mailto: link opens a draft filled from it", async () => {
  const app = await open("../../App.tsx", {
    modules: backend(JANE, null, "mailto:bob@example.com?subject=Launch%20check"),
    width: 1280,
    height: 820,
  });
  await app.waitFor("text:jane@example.com");
  await app.waitFor("Launch check");
});

// STOPGAP (SearchBar.tsx releaseSearchFocus): pressing a header button lets
// go of the search field first, so the press is not lost on macOS (see the
// NSH issue draft in docs/NSH-PORT.md). Remove with the stopgap.
test("a header button pressed while searching takes the press and releases the field", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 1280, height: 820 });
  await app.waitFor("id:app-menu-button");
  // Focus the field and wait until it holds what was typed: only then is it
  // the field, not the shortcut table, that hears the keys.
  await app.keyboard.press("/");
  await app.waitFor("text:leave");
  await app.keyboard.press("x");
  await app.waitUntil(() => app.value("id:header-search") === "x");
  await app.press("id:app-menu-button");
  // The press landed (the menu opened) and the field let go (its hint "esc leave" is gone), keeping its text.
  await app.waitFor("id:app-menu-inbox");
  await app.waitUntil(() => !app.shows("text:leave"));
  expect(app.value("id:header-search")).toBe("x");
  await app.keyboard.press("escape");
  await app.waitFor("id:app-menu-inbox", { state: "gone" });
  // `?` is the shortcut sheet again, not text.
  await app.keyboard.press("shift+/");
  await app.waitFor("text:Keyboard shortcuts");
  expect(app.value("id:header-search")).toBe("x");
});

test("on macOS the close button and Escape on the root hide the window, and the Dock brings it back", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 1280, height: 820, platform: "macos" });
  await app.waitFor("id:account-footer");
  const main = app.window("main");
  await main.pressClose();
  // Hidden, not closed: the window is still open, and the app still runs.
  expect(main.state()?.visible).toBe(false);
  await app.reopen();
  await app.waitUntil(() => main.state()?.visible === true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => main.state()?.visible === false);
  expect(main.state()).not.toBe(null);
  await app.reopen();
  await app.waitUntil(() => main.state()?.visible === true);
});

test("elsewhere the close button closes the window", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 1280, height: 820, platform: "linux" });
  await app.waitFor("id:account-footer");
  const main = app.window("main");
  await main.pressClose();
  expect(main.state()).toBe(null);
});

// A mobile device's status bar, notch and home indicator cover the screen's
// edges: the title bar starts below the safe area's top and the status line
// ends above its bottom. A tablet keeps the desktop's chrome (a phone's bars
// are MobileNav.test.tsx's). Desktops report their own title band in the safe
// area, which the window's TitleBar already reserves, so they keep the edge.
const TABLET_SAFE_AREA = { top: 24, bottom: 20 };

test("on a tablet the title bar and the status line keep clear of the safe area", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 1194, height: 834, platform: "ios", safeArea: TABLET_SAFE_AREA });
  await app.waitFor("status-bar");
  const search = app.layout("label:Search mail") ?? app.layout("label:Compose");
  expect(search !== null && search.y >= TABLET_SAFE_AREA.top).toBe(true);
  const status = app.layout("id:status-bar")!;
  expect(status.y + status.height <= 834 - TABLET_SAFE_AREA.bottom).toBe(true);
});

test("on a desktop the title bar stays at the window's top edge", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 1280, height: 820, platform: "macos", safeArea: { top: 28 } });
  await app.waitFor("status-bar");
  expect(app.layout("label:Search mail")!.y < 28).toBe(true);
});
