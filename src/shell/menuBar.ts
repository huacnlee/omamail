// The application menu: macOS's menu bar (on Windows each window's bar while
// its title bar shows; on Linux only the shortcuts). NSH's standard layout
// (website/docs/design-guides.md, "Give desktop apps a complete application
// menu"): the app menu, File, Edit, View, the mail's own Message, Calendar and
// Go, Window and Help.
//
// Every command here is a row of BINDINGS (src/keys/keymap.ts) and runs
// through the router (`runLive`), so a menu item and its key are one command.
// An item is enabled exactly when the router binds its key right now
// (`isLive`): AppKit's menus ignore a shortcut's `when` and would take a bare
// `e` typed into a field, so an item whose key is not live must be disabled,
// and a live key is the router's before it is the menu's (NSH's keymap runs
// first). Only the keys that walk a popup's rows (`OFF_MENU`) stay off the
// menu: they belong to the popup on screen.
import { computed, effect, openUrl } from "nsh";
import { isAvailable as hasMenuBar, Menu, type MenuItem } from "nsh/desktop";
import { app } from "../app/store";
import { mailboxStore } from "../features/mailbox";
import { settings } from "../features/settings";
import { keyReport } from "../keys/commands";
import * as Keys from "../keys/keymap";
import { isLive, runLive } from "../keys/router";
import { isOmarchyDesktop } from "../ui";
import { PROJECT_URL } from "./AppMenu";
import { checkForUpdates } from "./updates";

export const ISSUES_URL = PROJECT_URL + "/issues";

const SEP = { type: "separator" } as const;

/** A menu item that is not a separator. */
type Action = Exclude<MenuItem, { type: "separator" }>;

/** The binding each command item runs, for the test that every key is on the menu. */
const commandIds = new WeakMap<MenuItem, string[]>();

/** The binding ids `item` runs (none for a role or a link). */
export function commandsOf(item: MenuItem): string[] {
  return commandIds.get(item) ?? [];
}

/** The binding ids no menu item lists: the keys that walk a popup's own rows,
 * which belong to the popup on screen (recipient, guest and AI command suggestions,
 * and the AI dock's send). */
export const OFF_MENU = [
  "guestNext", "guestPrevious", "guestChoose", "recipientNext", "recipientPrevious",
  "assistantSend", "assistantCommandNext", "assistantCommandPrevious", "assistantChooseCommand",
];

/** The item for binding `id`, with its key `sequence` (the row's first by
 * default), enabled while the router binds that key. */
export function command(label: string, id: string, sequence?: string): Action {
  const row = Keys.byId(id);
  if (!row) throw new Error(`no binding ${id}`);
  const key = sequence ?? row.keys[0];
  const shortcut = Keys.nshKeystroke(key);
  const item: Action = {
    label,
    shortcut,
    // A key without a modifier is a field's while one is being typed in.
    when: Keys.isBare(key) && key !== "Escape" ? "notEditing" : "always",
    disabled: !isLive(id, key),
    onSelect: () => void runLive(id, key),
  };
  commandIds.set(item, [id]);
  return item;
}

/** One item for two rows that share a key in different contexts (the
 * reader's zoom and the calendar's hour zoom): enabled while either is live. */
function either(label: string, ids: [string, string], sequence: string): Action {
  const first = command(label, ids[0], sequence);
  const second = command(label, ids[1], sequence);
  const item: Action = {
    ...first,
    disabled: first.disabled && second.disabled,
    onSelect: () => void (runLive(ids[0], sequence) || runLive(ids[1], sequence)),
  };
  commandIds.set(item, [...ids]);
  return item;
}

function openExternal(url: string) {
  openUrl(url).catch(() => app.setNotice("Could not open " + url));
}

// What `e` and `d` will ask for changes as the cursor moves; read through
// these, the menu is rebuilt only when the answer does, not on every row.
const unarchives = computed(() => keyReport().actions?.archive === "unarchive");
const untrashes = computed(() => keyReport().actions?.trash === "untrash");

/** The application menu for the window's state now (reactive). */
export function menuBar(): MenuItem[] {
  const appearance = settings.appearance();
  const appearances = (["System", "Light", "Dark", "Omarchy"] as const)
    .filter((mode) => mode !== "Omarchy" || isOmarchyDesktop() || appearance === "Omarchy");
  const slots = mailboxStore.slots();
  const accounts = app.accounts();
  return [
    {
      label: "Omamail",
      submenu: [
        { role: "about", label: "About Omamail" },
        SEP,
        command("Settings...", "settings"),
        { label: "Check for Updates...", onSelect: checkForUpdates },
        SEP,
        { role: "hide", label: "Hide Omamail" },
        { role: "hideOthers", label: "Hide Others" },
        { role: "showAll", label: "Show All" },
        SEP,
        { role: "quit", label: "Quit Omamail" },
      ],
    },
    {
      label: "File",
      submenu: [
        command("New Message", "compose"),
        command("New Event", "createEvent"),
        SEP,
        command("Send", "send"),
        command("Undo Send", "undoSend"),
        SEP,
        command("Check for Mail", "refresh", "Ctrl+R"),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo", label: "Undo" },
        { role: "redo", label: "Redo" },
        SEP,
        { role: "cut", label: "Cut" },
        { role: "copy", label: "Copy" },
        { role: "paste", label: "Paste" },
        { role: "selectAll", label: "Select All" },
        SEP,
        command("Search", "search"),
      ],
    },
    {
      label: "View",
      submenu: [
        command(app.sidebarCollapsed() ? "Show Sidebar" : "Hide Sidebar", "toggleSidebar"),
        SEP,
        either("Zoom In", ["zoomIn", "calendarZoomIn"], "Ctrl++"),
        either("Zoom Out", ["zoomOut", "calendarZoomOut"], "Ctrl+-"),
        either("Actual Size", ["zoomReset", "calendarZoomReset"], "Ctrl+0"),
        SEP,
        {
          label: "Appearance",
          submenu: appearances.map((mode) => ({
            label: mode,
            checked: appearance === mode,
            onSelect: () => settings.setAppearance(mode),
          })),
        },
        SEP,
        // No label: AppKit titles it Enter / Exit Full Screen with the window's state.
        { role: "toggleFullScreen" },
      ],
    },
    {
      label: "Message",
      submenu: [
        command("Open", "open", "o"),
        command("Open in Browser", "openInBrowser"),
        SEP,
        command("Reply", "reply"),
        command("Reply All", "replyAll"),
        command("Forward", "forward"),
        SEP,
        command(unarchives() ? "Move to Inbox" : "Archive", "archive"),
        command(untrashes() ? "Restore" : "Move to Trash", "trash", "Ctrl+Backspace"),
        command("Move To...", "moveToLabel"),
        SEP,
        command("Star or Unstar", "star"),
        command("Mark as Read", "markRead"),
        command("Mark as Unread", "markUnread"),
        SEP,
        command("Select or Deselect", "toggleCheck"),
        command("Select All Messages", "checkAll"),
        command("Extend Selection Down", "extendDown"),
        command("Extend Selection Up", "extendUp"),
        SEP,
        command("Ask AI...", "askAgent"),
      ],
    },
    {
      label: "Calendar",
      submenu: [
        command("Open Event", "openCalendarEvent", "o"),
        command("Save Event", "saveEvent", "Ctrl+Return"),
        command("Undo Last Event Change", "calendarUndo"),
        SEP,
        command("Today", "calendarToday"),
        command("Previous Period", "calendarPreviousPeriod"),
        command("Next Period", "calendarNextPeriod"),
        command("Next Event", "calendarNext"),
        command("Previous Event", "calendarPrevious"),
        SEP,
        command("Day", "calendarDay"),
        command("Week", "calendarWeek"),
        command("Month", "calendarMonth"),
        command("Agenda", "calendarAgenda"),
      ],
    },
    {
      label: "Go",
      submenu: [
        command("Back", "back"),
        SEP,
        command("Mail", "mailView"),
        command("Calendar", "calendarView"),
        command("Switch Between Mail and Calendar", "calendar"),
        SEP,
        command("Next Message", "cursorDown"),
        command("Previous Message", "cursorUp"),
        command("First Message", "cursorFirst"),
        command("Last Message", "cursorLast"),
        command("Open Message", "openReader"),
        command("Back to List", "backToList"),
        command("Next in Conversation", "nextMember"),
        command("Previous in Conversation", "previousMember"),
        command("Scroll Down", "scrollDown"),
        command("Scroll Up", "scrollUp"),
        SEP,
        {
          label: "Mailbox",
          disabled: slots.length === 0,
          submenu: slots.length === 0
            ? [{ label: "No Mailboxes", disabled: true }]
            : slots.map((slot, at) => command(slot.name, "goMailbox", `Ctrl+${at + 1}`)),
        },
        {
          label: "Account",
          disabled: accounts.length === 0,
          submenu: [
            ...accounts.slice(0, 10).map((account, at) =>
              command(account.label || account.email, "goAccount", `Alt+${(at + 1) % 10}`)),
            ...(accounts.length > 0 ? [SEP] : []),
            command("Switch Account...", "switchAccount"),
          ],
        },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize", label: "Minimize" },
        { role: "zoom", label: "Zoom" },
        SEP,
        { role: "close", label: "Close" },
      ],
    },
    {
      label: "Help",
      submenu: [
        command("Keyboard Shortcuts", "help"),
        SEP,
        { label: "Omamail on GitHub", onSelect: () => openExternal(PROJECT_URL) },
        { label: "Report an Issue...", onSelect: () => openExternal(ISSUES_URL) },
      ],
    },
  ];
}

/** Keeps the application menu in step with the window while the calling component is mounted. */
export function useMenuBar(): void {
  if (!hasMenuBar) return;
  effect(() => Menu.setApplicationMenu(menuBar()));
}
