// The ui overlays open now, newest last: the topmost takes Escape. A dialog
// binds Escape itself only while it is the topmost (so a popover or select
// open inside it closes first, and the dialog on the next Escape), and no
// overlay closes on Escape while an input method composes (Escape is the
// composition's then).
//
// Each window has a stack of its own: a draft's window can ask its question
// while the mail window shows a picture.
import { cleanup, context, effect, keymap, signal, untracked } from "nsh";
import { currentWindow } from "nsh/desktop";
import { imeComposing } from "./ime";

const open = signal<Array<{ id: number; window: string }>>([]);
let next = 1;

/** Whether the pane around the calling component shows (reactive): `SplitPanel` provides it. */
export const PaneShown = context<() => boolean>(() => true);

/** The window the calling component is in; "main" where there are no desktop windows (a phone, the web). */
function windowHere(): string {
  try {
    return currentWindow().id;
  } catch {
    return "main";
  }
}

/**
 * Notes the overlay as open while `isOpen()` is; `isTop()` says whether it is
 * the newest open one in its window. `close` runs when the pane around it hides: a hidden
 * pane keeps its content, so the overlay would hold the keyboard unseen and
 * come back with the pane.
 */
export function trackOverlay(isOpen: () => boolean, close?: () => void): { isTop: () => boolean; window: string } {
  const id = next++;
  const window = windowHere();
  const listed = (list: Array<{ id: number }>) => list.some((x) => x.id === id);
  const remove = () => open.update((list) => (listed(list) ? list.filter((x) => x.id !== id) : list));
  effect(() => {
    if (isOpen()) {
      untracked(() => open.update((list) => (listed(list) ? list : [...list, { id, window }])));
      return remove;
    }
    untracked(remove);
  });
  cleanup(remove);
  const shown = PaneShown();
  effect(() => {
    if (close && isOpen() && !shown()) untracked(close);
  });
  return { isTop: () => open().findLast((x) => x.window === window)?.id === id, window };
}

/** Whether any ui overlay is open (reactive). */
export function overlayOpen(): boolean {
  return open().length > 0;
}

/** The windows with a dialog open, one id per dialog. */
const dialogs = signal<string[]>([]);

/** Notes a dialog in the calling component's window as open while `isOpen()` is. */
export function trackDialog(isOpen: () => boolean): void {
  const window = windowHere();
  effect(() => {
    if (!isOpen()) return;
    untracked(() => dialogs.update((list) => [...list, window]));
    return () => dialogs.update((list) => list.filter((_, at) => at !== list.indexOf(window)));
  });
}

/** The ids of the windows with a dialog open (reactive). */
export function dialogWindows(): readonly string[] {
  return dialogs();
}

/** Whether Escape may close an overlay now: not while an input method composes (reactive). */
export function escapeMayClose(): boolean {
  return !imeComposing();
}

/** An overlay's onOpenChange that drops a close while an input method composes (the Escape was the composition's). */
export function imeSafe<E extends { open: boolean }>(handler: (e: E) => void): (e: E) => void {
  return (e) => {
    if (!e.open && untracked(imeComposing)) return;
    handler(e);
  };
}

/** By window: closes the topmost dialog, sheet or panel. No entry while Escape is not one's. */
const closers = new Map<string, () => void>();

/**
 * Escape closes an open dialog, sheet or panel even from a focused text field
 * (which keeps Escape from the overlay's own native handling): an app
 * binding, made only while the overlay is the topmost ui overlay and no input
 * method composes. The key router binds Escape too, and whichever bound last
 * gets the key, so the router closes the same overlay through `closeTopOverlay`.
 */
export function useEscapeToClose(isOpen: () => boolean, close: () => void): void {
  const overlay = trackOverlay(isOpen, close);
  effect(() => {
    if (!isOpen() || !overlay.isTop() || imeComposing()) return;
    const run = () => close();
    const unbind = keymap.bind("escape", run, { when: "always" });
    closers.set(overlay.window, run);
    return () => {
      unbind();
      if (closers.get(overlay.window) === run) closers.delete(overlay.window);
    };
  });
}

/** Closes the dialog, sheet or panel Escape belongs to now in `window`; false when there is none. */
export function closeTopOverlay(window: string): boolean {
  const close = closers.get(window);
  close?.();
  return close !== undefined;
}
