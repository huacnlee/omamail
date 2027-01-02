// The one router: binds every sequence the table makes live in the current
// context through `keymap.bind`, and only those, so a key that does nothing
// here is not consumed and reaches the focused control. Port of
// omarchy/ui/components/KeyRouter.qml and App.qml's goBack (docs/KEYS.md).
import { cleanup, computed, effect, keymap as nshKeymap, signal, untracked } from "nsh";
import { focusedWindow } from "nsh/desktop";
import { chooseMailbox } from "../app/bootstrap";
import { app } from "../app/store";
import { hasCommand, keyReport, runCommand, runEscapeLayers, keyLayer } from "./commands";
import * as Keys from "./keymap";
import { closeTopOverlay, dialogWindows, imeComposing, textInputActive } from "../ui";

/** The id compose gives the window a draft moves to (features/compose). */
const COMPOSE_WINDOW = "compose";
/** The mail window's id (App.tsx). */
const MAIN_WINDOW = "main";

/** A draft's own window has the keyboard (reactive): its keys are compose's
 * then, whatever the mail window behind it shows. */
export const composeWindowFocused = computed(() => {
  try {
    return focusedWindow()?.id === COMPOSE_WINDOW;
  } catch {
    // No desktop windows here (a phone, the web).
    return false;
  }
});

/** A dialog is open in the window that has the keyboard (reactive): the mail's, or a draft's own. */
const dialogHasKeys = () => dialogWindows().some((id) => (id === COMPOSE_WINDOW) === composeWindowFocused());

/** The window's keyboard context (reactive). */
export const keyContext = computed<Keys.KeyContext>(() => {
  const report = keyReport();
  if (composeWindowFocused()) {
    return Keys.contextFor({ assistantEditing: report.assistantEditing, assistantCommands: report.assistantCommands,
      recipientSuggestions: report.recipientSuggestions, composing: true });
  }
  return Keys.contextFor({
    ...report,
    showPage: app.showPage(),
    composing: app.composing() || report.composing === true,
    eventComposing: app.navOverlay()?.kind === "eventComposer" || report.eventComposing === true,
    searchFocused: app.searchFocused(),
    calendarVisible: app.calendarVisible(),
    currentView: app.readerOpen() ? "reader" : "list",
  });
});

/** Escape: the nearest thing to leave, in docs/KEYS.md's order. */
export function goBack(): void {
  // The shortcut sheet is the topmost thing whenever it is up.
  if (app.helpOpen()) {
    app.toggleHelp();
    return;
  }
  // An open dialog closes before anything behind it; only the event editor's
  // guest suggestions are in front of one. The other window's stays.
  const inDraft = composeWindowFocused();
  if ((inDraft || !keyReport().guestSuggestions) && closeTopOverlay(inDraft ? COMPOSE_WINDOW : MAIN_WINDOW)) return;
  // Guest suggestions, a calendar preview, the assistant's commands, history
  // or a running reply, a compose agent: whatever registered a layer.
  if (runEscapeLayers()) return;
  // In the draft's own window the mail window's popups and ticks are not in
  // reach; Escape is the draft's.
  if (composeWindowFocused()) {
    back();
    return;
  }
  // A popup that is not a place (accounts, labels, move).
  const overlay = app.overlay();
  if (overlay !== "" && overlay !== "compose" && overlay !== "eventComposer" && overlay !== "shortcuts") {
    app.closeOverlay();
    return;
  }
  // Ticked rows untick and go nowhere, as in every file manager.
  if (app.checked().length > 0 && !app.showPage() && !app.composing() && !app.calendarVisible()) {
    app.setChecked([]);
    return;
  }
  back();
}

/** Back one place. A draft, an event being written and an event's detail
 * close through their own feature, which may ask first. */
export function back(): void {
  // The draft's own window: back is leaving the draft, which may ask first.
  if (composeWindowFocused()) {
    runCommand("leave:compose");
    return;
  }
  const top = app.nav()[app.nav().length - 1];
  if (top && (top.kind === "compose" || top.kind === "eventComposer" || top.kind === "calendarDetail")) {
    if (runCommand("leave:" + top.kind)) return;
  }
  app.back();
}

/** What the shell does for an id no feature answers. */
const SHELL: Record<string, (event: { slot: number }) => void> = {
  back: () => goBack(),
  help: () => app.toggleHelp(),
  search: () => app.focusSearch(),
  settings: () => app.openPage("settings"),
  // A new message, as the header's Compose does; a feature that edits the
  // draft under the cursor (Drafts) registers "compose" and wins.
  compose: () => app.openOverlay("compose"),
  toggleSidebar: () => app.toggleSidebar(),
  calendar: () => app.openPage(app.calendarVisible() ? "mail" : "calendar"),
  mailView: () => app.openPage("mail"),
  calendarView: () => app.openPage("calendar"),
  backToList: () => app.closeReader(),
  openReader: () => {
    const id = app.cursorId();
    if (id !== "") app.select(id);
  },
  open: () => {
    const id = app.cursorId();
    if (id !== "") app.select(id);
  },
  goAccount: ({ slot }) => {
    const target = app.accounts()[slot];
    if (target) chooseMailbox(target.id);
  },
};

/** Ids the shell runs itself even when a feature registered them. */
const SHELL_FIRST = new Set(["back", "help"]);

/** Rows whose held key repeats (moving, scrolling). */
const REPEATS = new Set([
  "cursorDown", "cursorUp", "scrollDown", "scrollUp", "calendarNext", "calendarPrevious",
  "guestNext", "guestPrevious", "recipientNext", "recipientPrevious", "assistantCommandNext", "assistantCommandPrevious",
  "calendarPreviousPeriod", "calendarNextPeriod", "nextMember", "previousMember", "extendDown", "extendUp",
]);

function dispatch(entry: Keys.SequenceEntry): void {
  app.setKeyboardDriven(true);
  const slot = Keys.slotFor(entry.id, entry.sequence);
  const shell = SHELL[entry.id];
  if (shell && SHELL_FIRST.has(entry.id)) {
    shell({ slot });
    return;
  }
  if (runCommand(entry.id, slot, entry.sequence)) return;
  if (shell) shell({ slot });
}

/** The live table for a context: one entry per keystroke, the first row
 * that claims it (the table has no conflicts within a context, and two
 * spellings of one key, Return and Enter, collapse here). */
export function liveEntries(context: Keys.KeyContext, overlay: boolean,
  answered: (id: string) => boolean): Array<{ keystroke: string; entry: Keys.SequenceEntry }> {
  const out: Array<{ keystroke: string; entry: Keys.SequenceEntry }> = [];
  const seen = new Set<string>();
  for (const entry of Keys.sequencesFor(context)) {
    if (!Keys.isSequenceEnabled(entry.binding, entry.sequence, context, overlay)) continue;
    if (!answered(entry.id)) continue;
    const keystroke = Keys.nshKeystroke(entry.sequence);
    if (seen.has(keystroke)) continue;
    seen.add(keystroke);
    out.push({ keystroke, entry });
  }
  return out;
}

/** Keys OverlayPanel's content handles itself (ui/OverlayPanel.tsx). */
const SHEET_KEYS = ["up", "down", "pageup", "pagedown", "home", "end", "space", "shift+space"];

/** A key that types a character in a field: one character, or Shift and one
 * character ("shift+j", "shift+/"). */
export function isPlainKey(keystroke: string): boolean {
  const k = keystroke.toLowerCase();
  if (k.length === 1) return true;
  if (k.startsWith("shift+") && k.length === 7) return true;
  return k === "space" || k === "shift+space";
}

/** How many mounted components run the router (`useKeyRouter`). */
const routers = signal(0);

interface LiveBindings {
  keys: Map<string, Keys.SequenceEntry>;
  layer: Record<string, () => void> | null;
  typing: boolean;
  fieldActive: boolean;
}

/** What the router binds right now (reactive): every live keystroke and the
 * row it runs, after the input method, the focused field, the open key
 * layer and the shortcut sheet have taken theirs. The application menu
 * (src/shell/menuBar.ts) reads the same map, so an item is enabled exactly
 * when its shortcut works. */
export const liveBindings = computed((): LiveBindings => {
  const keys = new Map<string, Keys.SequenceEntry>();
  const layer = keyLayer();
  // No window has the router: nothing is bound (a hidden window, a test).
  if (routers() === 0) return { keys, layer: null, typing: false, fieldActive: false };
  // An input method is composing (pinyin, kana, hangul): Return picks a
  // candidate and Escape cancels it, so no shortcut is bound at all, not
  // even a layer's or Escape. They come back when the composition ends.
  if (imeComposing()) return { keys, layer: null, typing: false, fieldActive: false };
  // A dialog is open: the table waits, or a key would act on the mail or the
  // draft behind it. A picker's own keys are its layer.
  if (dialogHasKeys()) return { keys, layer, typing: false, fieldActive: false };
  // A text field has the focus: its letters are being typed, so the plain
  // single-key shortcuts stand aside even where they would be "always".
  const fieldActive = textInputActive();
  const context = keyContext();
  const overlay = app.helpOpen();
  const entries = liveEntries(context, overlay, (id) => id in SHELL || hasCommand(id));
  const typing = (Keys.TEXT_CONTEXTS as readonly string[]).includes(context);
  const taken = new Set(layer ? Object.keys(layer) : []);
  // The shortcut sheet's content scrolls itself on these while it has the
  // focus; an app binding of them would take them first.
  if (overlay) for (const key of SHEET_KEYS) taken.add(key);
  for (const { keystroke, entry } of entries) {
    if (taken.has(keystroke) || (fieldActive && isPlainKey(keystroke))) continue;
    keys.set(keystroke, entry);
  }
  return { keys, layer, typing, fieldActive };
});

/** Whether a bound key fires over a focused field (`when: "always"`): in a
 * context made for typing its few keys win over the field; Escape wins
 * everywhere, since leaving is never the field's to refuse. */
function firesOverField(typing: boolean, entry: Keys.SequenceEntry): boolean {
  return typing || entry.sequence === "Escape";
}

/** Whether `id`'s key `sequence` (as the table spells it) reaches the router
 * right now (reactive): bound, and not left to a focused field that uses it
 * (an arrow, Ctrl+A in a popup's filter line). */
export function isLive(id: string, sequence: string): boolean {
  const { keys, typing, fieldActive } = liveBindings();
  const entry = keys.get(Keys.nshKeystroke(sequence));
  return !!entry && entry.id === id && (!fieldActive || firesOverField(typing, entry));
}

/** Runs `id` as its key `sequence` would, if that key reaches the router now. */
export function runLive(id: string, sequence: string): boolean {
  if (!untracked(() => isLive(id, sequence))) return false;
  dispatch(untracked(() => liveBindings().keys.get(Keys.nshKeystroke(sequence)))!);
  return true;
}

/** Binds the router for as long as the calling component is mounted. Call it
 * from a component inside the window. */
export function useKeyRouter(): void {
  routers.update((n) => n + 1);
  cleanup(() => routers.update((n) => n - 1));
  effect(() => {
    const { keys, layer, typing } = liveBindings();
    const layerUnbinds = untracked(() => Object.keys(layer ?? {}).map((keystroke) =>
      nshKeymap.bind(keystroke, () => layer![keystroke](), { when: "always", repeat: true })));
    const unbinds = untracked(() => [...keys].map(([keystroke, entry]) => {
      return nshKeymap.bind(keystroke, () => dispatch(entry), {
        when: firesOverField(typing, entry) ? "always" : undefined,
        repeat: REPEATS.has(entry.id),
      });
    }));
    return () => {
      for (const unbind of unbinds) unbind();
      for (const unbind of layerUnbinds) unbind();
    };
  });
}

/** Whether there is a step back that is not closing the window (Qt's
 * MouseBack.canGoBack): history, ticked rows, a focused or filled search. */
export function canGoBack(): boolean {
  return app.nav().length > 1 || app.helpOpen() || app.checked().length > 0
    || app.searchFocused() || app.query() !== "" || (app.overlay() !== "" && app.overlay() !== "shortcuts");
}

/** The mouse's back button: Escape's intent, except that it never closes the
 * window. A layer (the assistant, a popup) still takes it first. */
export function mouseBack(): void {
  if (canGoBack()) goBack();
  else runEscapeLayers();
}
