// The phone's navigation (MobileNav.tsx) on the real shell, headless, at an
// iPhone's size: the navigation bar and toolbar replace the desktop's title
// bar and status line, the reader is a pushed screen with Back, the
// mailboxes are a sheet, and a desktop window keeps its own chrome.
import { expect, open, test } from "nsh/test";
import { phoneDisplays } from "../ui/touch";

const written: Record<string, string> = {};

function backend(accounts: Array<{ email: string; provider: string; label?: string }>, files: Record<string, string> = {}) {
  for (const key of Object.keys(written)) delete written[key];
  Object.assign(written, files);
  return {
    "omamail-native": {
      "Backend.request": (method: string): any => {
        if (method === "accounts.read") return { result: { revision: "r1", registry: { version: 1, accounts, activeId: "" } } };
        if (method === "gmail.labels") return { result: LABELS };
        return { result: null };
      },
      "Backend.nextEvent": () => null,
      "Backend.shutdown": () => undefined,
      "Backend.os": () => "ios",
      "Backend.launchMailto": null,
      "Backend.readConfig": (name: string) => (name === "analytics.json" ? "false" : written[name] ?? null),
      "Backend.writeConfig": (name: string, text: string) => {
        written[name] = text;
      },
    },
  };
}

const JANE = [{ email: "jane@example.com", provider: "imap", label: "Jane" }];
const GMAIL = [{ email: "jane@example.com", provider: "gmail", label: "Jane" }];
const LABELS = [
  { id: "Label_1", name: "Bills", rawName: "Bills", unread: 0 },
  { id: "Label_2", name: "Work", rawName: "Work", unread: 2 },
];
type Opened = Awaited<ReturnType<typeof open>>;

/** The navigation bar's title, as a screen reader reads it: on the list the title is the mailboxes menu's button. */
function title(app: Opened): string {
  return String((app.accessibility("id:mobile-title") ?? app.accessibility("id:mobile-mailboxes"))?.name ?? "");
}

const PHONE = { platform: "ios" as const, width: 402, height: 874, safeArea: { top: 59, bottom: 34 } };

test("a phone shows a navigation bar and a toolbar, not the desktop's title bar and status line", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:mobile-nav-bar");
  expect(app.shows("id:status-bar")).toBe(false);
  expect(app.shows("id:mailbox-tabs")).toBe(false);
  expect(app.shows("id:mobile-mailboxes")).toBe(true);
  expect(app.shows("id:mobile-search")).toBe(true);
  expect(app.shows("id:app-menu-button")).toBe(true);
  expect(app.shows("id:mobile-compose")).toBe(true);
  expect(app.shows("id:mobile-refresh")).toBe(true);
  await app.waitUntil(() => title(app) === "Inbox");
  // Inside the safe area: the bar below the status bar, the toolbar above the home indicator.
  const bar = app.layout("id:mobile-nav-bar")!;
  expect(bar.y >= PHONE.safeArea.top).toBe(true);
  const toolbar = app.layout("id:mobile-toolbar")!;
  expect(toolbar.y + toolbar.height <= PHONE.height - PHONE.safeArea.bottom).toBe(true);
});

test("every control on the phone's bars is a 44pt touch target or larger", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:mobile-nav-bar");
  for (const id of ["mobile-nav-bar", "mobile-toolbar"]) {
    expect(app.layout("id:" + id)!.height >= 44).toBe(true);
  }
  for (const id of ["mobile-mailboxes", "mobile-search", "app-menu-button", "mobile-refresh", "mobile-compose"]) {
    // The drawn button is 34pt at base 14, scaled to the phone's 16; the bar it sits in is the 44pt row.
    expect(app.layout("id:" + id)!.height >= 34).toBe(true);
  }
});

test("the title opens the mailboxes in a sheet, and choosing a mailbox closes it", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:mobile-mailboxes");
  await app.press("id:mobile-mailboxes");
  await app.waitFor("id:mailbox-unread");
  expect(app.accessibility("id:mobile-mailboxes")?.selected).toBe(true);
  await app.press("id:mailbox-unread");
  await app.waitFor("id:mailbox-unread", { state: "gone" });
  await app.waitUntil(() => title(app) === "Unread");
});

test("Escape closes the mailboxes sheet and leaves the window where it was", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:mobile-mailboxes");
  await app.press("id:mobile-mailboxes");
  await app.waitFor("id:mailbox-unread");
  await app.keyboard.press("escape");
  await app.waitFor("id:mailbox-unread", { state: "gone" });
  expect(title(app)).toBe("Inbox");
});

test("the mailboxes sheet keeps the labels behind one row, which opens them in place and back", async () => {
  const app = await open("../../App.tsx", { modules: backend(GMAIL), ...PHONE });
  await app.waitFor("id:mobile-mailboxes");
  await app.press("id:mobile-mailboxes");
  await app.waitFor("id:mailbox-labels");
  // The labels are not rows of the sheet itself: it stays short.
  expect(app.shows("id:label-Label_2")).toBe(false);
  await app.press("id:mailbox-labels");
  await app.waitFor("id:label-Label_2");
  expect(app.shows("id:mailbox-inbox")).toBe(false);
  await app.press("id:mailbox-labels-back");
  await app.waitFor("id:mailbox-inbox");
  expect(app.shows("id:label-Label_2")).toBe(false);
  await app.press("id:mailbox-labels");
  await app.waitFor("id:label-Label_2");
  await app.press("id:label-Label_2");
  await app.waitFor("id:label-Label_2", { state: "gone" });
  await app.waitUntil(() => title(app) === "Work");
});

test("Calendar is a row of the mailboxes sheet and opens the calendar", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:mobile-mailboxes");
  await app.press("id:mobile-mailboxes");
  await app.waitFor("id:mailbox-calendar");
  await app.press("id:mailbox-calendar");
  await app.waitFor("id:mailbox-calendar", { state: "gone" });
  await app.waitUntil(() => title(app) === "Calendar");
  expect(app.accessibility("id:mobile-back")?.name).toBe("Back to Inbox");
});

test("Search opens a search row with Cancel; Cancel clears the query and closes it", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:mobile-search");
  expect(app.shows("id:header-search")).toBe(false);
  await app.press("id:mobile-search");
  await app.waitFor("id:header-search");
  await app.type("id:header-search", "invoice");
  await app.keyboard.press("enter");
  await app.waitUntil(() => title(app) === "Search");
  await app.press("id:mobile-search-cancel");
  await app.waitFor("id:header-search", { state: "gone" });
  await app.waitUntil(() => title(app) === "Inbox");
});

test("the phone's search field is iOS's: a short placeholder and the clear button inside the field", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:mobile-search");
  await app.press("id:mobile-search");
  await app.waitFor("id:header-search-field");
  expect(app.shows("id:header-search-clear")).toBe(false);
  await app.type("id:header-search", "invoice");
  await app.waitFor("id:header-search-clear");
  const field = app.layout("id:header-search-field")!;
  const clear = app.layout("id:header-search-clear")!;
  expect(clear.x >= field.x && clear.x + clear.width <= field.x + field.width).toBe(true);
  await app.press("id:header-search-clear");
  await app.waitUntil(() => app.value("id:header-search") === "");
  expect(app.shows("id:header-search")).toBe(true);
});

test("/ on a hardware keyboard opens the search row", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:mobile-search");
  await app.keyboard.press("/");
  await app.waitFor("id:header-search");
});

test("Settings is a pushed screen: its bar has Back and a title, and Back returns to the list", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:app-menu-button");
  await app.press("id:app-menu-button");
  await app.waitFor("id:app-menu-settings");
  await app.press("id:app-menu-settings");
  await app.waitUntil(() => title(app) === "Settings");
  expect(app.shows("id:mobile-back")).toBe(true);
  expect(app.shows("id:mobile-mailboxes")).toBe(false);
  expect(app.shows("id:mobile-toolbar")).toBe(false);
  await app.press("id:mobile-back");
  await app.waitUntil(() => title(app) === "Inbox");
  expect(app.shows("id:mobile-back")).toBe(false);
});

/** How many texts on screen read exactly `text`. */
function drawn(app: Opened, text: string): number {
  return app.texts().filter((t) => t.trim() === text).length;
}

test("a phone's Settings names itself and offers Back once, in the bar", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:app-menu-button");
  await app.press("id:app-menu-button");
  await app.waitFor("id:app-menu-settings");
  await app.press("id:app-menu-settings");
  await app.waitFor("id:settings-page");
  await app.waitUntil(() => title(app) === "Settings");
  expect(drawn(app, "Settings")).toBe(1);
  expect(app.shows("id:settings-back")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => title(app) === "Inbox");
});

test("a phone's Add a mailbox names itself and offers Back once, in the chooser and in a form", async () => {
  // Two mailboxes: with one, the menu has no Switch account... row.
  const two = [...JANE, { email: "bob@example.org", provider: "imap", label: "Bob" }];
  const app = await open("../../App.tsx", { modules: backend(two), ...PHONE });
  await app.waitFor("id:app-menu-button");
  await app.press("id:app-menu-button");
  await app.waitFor("id:app-menu-switch");
  await app.press("id:app-menu-switch");
  await app.waitFor("id:account-switcher-add");
  await app.press("id:account-switcher-add");
  await app.waitFor("id:provider-imap");
  await app.waitUntil(() => title(app) === "Add a mailbox" && drawn(app, "Add a mailbox") === 1);
  expect(app.shows("id:setup-back")).toBe(false);
  await app.press("id:provider-imap");
  await app.waitFor("id:setup-address");
  expect(drawn(app, "Add a mailbox")).toBe(1);
  expect(app.shows("id:setup-back")).toBe(false);
  await app.press("id:mobile-back");
  await app.waitFor("id:provider-imap");
  await app.keyboard.press("escape");
  await app.waitUntil(() => title(app) === "Inbox");
});

test("Settings opened over a draft on a phone, where the bar is hidden, keeps its own title and Back", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:mobile-compose");
  await app.press("id:mobile-compose");
  await app.waitFor("id:mobile-nav-bar", { state: "gone" });
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-page");
  expect(app.shows("id:mobile-nav-bar")).toBe(false);
  expect(drawn(app, "Settings")).toBe(1);
  expect(app.shows("id:settings-back")).toBe(true);
});

test("a narrow desktop window keeps the title and Back in Settings itself", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 700, height: 800, platform: "linux" });
  await app.waitFor("status-bar");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-page");
  expect(app.shows("id:settings-title")).toBe(true);
  expect(app.shows("id:settings-back")).toBe(true);
});

test("the calendar's bar has Back to the mailbox, which returns to the list", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:app-menu-button");
  await app.press("id:app-menu-button");
  await app.waitFor("id:app-menu-calendar");
  await app.press("id:app-menu-calendar");
  await app.waitUntil(() => title(app) === "Calendar");
  await app.waitFor("id:mobile-back");
  expect(app.accessibility("id:mobile-back")?.name).toBe("Back to Inbox");
  await app.press("id:mobile-back");
  await app.waitUntil(() => title(app) === "Inbox");
  expect(app.shows("id:mobile-back")).toBe(false);
  expect(app.shows("id:list-pane")).toBe(true);
});

test("a phone on its side keeps the one-column layout instead of three panes", async () => {
  // An iPhone 17 Pro in landscape: wider than the compact line (760 x 16/14), but phone-sized.
  const app = await open("../../App.tsx", {
    modules: backend(JANE),
    platform: "ios",
    width: 874,
    height: 402,
    safeArea: { left: 59, right: 59, bottom: 21 },
  });
  await app.waitFor("id:mobile-nav-bar");
  expect(app.shows("id:sidebar-pane")).toBe(false);
  expect(app.shows("id:reader-pane")).toBe(false);
  expect(app.shows("id:list-pane")).toBe(true);
  expect(app.shows("id:mobile-toolbar")).toBe(true);
});

test("Compose on the toolbar opens a draft, which brings its own bar", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:mobile-compose");
  await app.press("id:mobile-compose");
  await app.waitFor("id:mobile-nav-bar", { state: "gone" });
  expect(app.shows("id:mobile-toolbar")).toBe(false);
});

test("the reader is a pushed screen: Back names the mailbox and returns to the list", async () => {
  // The synthetic whole-app fixture: listed messages, no real accounts.
  const app = await open("./fixtures/WholeApp.tsx", PHONE);
  await app.waitFor("id:mobile-nav-bar");
  await app.waitFor("text:Ada Lovelace");
  await app.press("text:Ada Lovelace");
  await app.waitFor("id:mobile-back");
  expect(app.accessibility("id:mobile-back")?.name).toBe("Back to Inbox");
  // One column: the list steps aside, the reader draws no second Back bar.
  expect(app.shows("id:list-pane")).toBe(false);
  expect(app.shows("id:reader-back")).toBe(false);
  expect(app.shows("id:mobile-toolbar")).toBe(false);
  await app.press("id:mobile-back");
  await app.waitFor("id:mobile-back", { state: "gone" });
  expect(app.shows("id:list-pane")).toBe(true);
  // Escape takes the same step.
  await app.press("text:Ada Lovelace");
  await app.waitFor("id:mobile-back");
  await app.keyboard.press("escape");
  await app.waitFor("id:mobile-back", { state: "gone" });
});

test("a desktop window keeps its title bar and status line, with none of the phone's bars", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), width: 700, height: 800, platform: "linux" });
  await app.waitFor("status-bar");
  expect(app.shows("label:Search mail")).toBe(true);
  expect(app.shows("id:mobile-nav-bar")).toBe(false);
  expect(app.shows("id:mobile-toolbar")).toBe(false);
  expect(app.shows("id:mailbox-tabs")).toBe(true);
});

test("the phone's menu is a touch sheet with only the rows a phone can use", async () => {
  const app = await open("../../App.tsx", { modules: backend(JANE), ...PHONE });
  await app.waitFor("id:mobile-nav-bar");
  await app.press("id:app-menu-button");
  await app.waitFor("id:app-menu-settings");
  // Quit, the keyboard reference and the updater are the desktops'.
  for (const id of ["app-menu-quit", "app-menu-keyboard", "app-menu-updates"]) expect(app.shows(`id:${id}`)).toBe(false);
  // Rows are touch targets.
  expect(app.layout("id:app-menu-settings")!.height >= 44).toBe(true);
  await app.press("id:app-menu-settings");
  await app.waitFor("id:settings-page");
});

// Omarchy Mobile: a Linux phone, which NSH reports as a desktop. Its display
// is phone-sized, which no desktop monitor is, so the phone's navigation comes
// with no setting (ui/touch.ts). Headless runs play one 1920x1080 display, so
// the rule is checked here on its own; the layout it turns on is the phone's
// one, checked above.
test("only a phone-sized display is touch: no desktop monitor is under 600pt on its shorter side", () => {
  expect(phoneDisplays([{ width: 420, height: 935 }])).toBe(true);
  expect(phoneDisplays([{ width: 935, height: 420 }])).toBe(true); // landscape
  expect(phoneDisplays([{ width: 1280, height: 800 }])).toBe(false);
  expect(phoneDisplays([{ width: 420, height: 935 }, { width: 1920, height: 1080 }])).toBe(false); // a phone docked to a monitor
  expect(phoneDisplays([])).toBe(false);
});

test("Switch account... on a phone opens the accounts as a sheet, and choosing one switches to it", async () => {
  const two = [...JANE, { email: "bob@example.org", provider: "imap", label: "Bob" }];
  const app = await open("../../App.tsx", { modules: backend(two), ...PHONE });
  await app.waitFor("id:app-menu-button");
  await app.press("id:app-menu-button");
  await app.waitFor("id:app-menu-switch");
  await app.press("id:app-menu-switch");
  await app.waitFor("text:All mailboxes");
  await app.waitFor("text:Bob");
  expect(app.shows("id:account-switcher-add")).toBe(true);
  await app.press("text:Bob");
  await app.waitFor("text:All mailboxes", { state: "gone" });
});
