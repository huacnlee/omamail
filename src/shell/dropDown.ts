import { openUrl, type OpenUrlResult } from "nsh";
import { InboxWorkspace } from "omamail-native";
import type { OpeningMode } from "./launchSource";

let inWorkspace = false;
let mayHaveCompanion = false;
let quitting = false;
let reconcileOnNextLaunch = false;
let dismissals = 0;
export type InboxPresentation = "window" | "shown" | "hidden";
let placement = Promise.resolve();

function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const result = placement.then(run);
  placement = result.then(() => {}, () => {});
  return result;
}

export function dropDownSupported(): boolean {
  try {
    return InboxWorkspace.supported();
  } catch {
    return false;
  }
}

/** Null reveals the existing placement, as when a reminder is pressed. */
export function presentInbox(mode: OpeningMode | null, focusWindow = false): Promise<InboxPresentation> {
  if (quitting) return Promise.resolve("window");
  return enqueue(() => placeInbox(mode, focusWindow));
}

async function placeInbox(mode: OpeningMode | null, focusWindow: boolean): Promise<InboxPresentation> {
  if (!dropDownSupported() || (mode !== "Drop-down" && !inWorkspace && !reconcileOnNextLaunch && !focusWindow)) return "window";
  try {
    const result = await InboxWorkspace.present(mode === null ? null : mode === "Drop-down");
    if (mode !== null) reconcileOnNextLaunch = false;
    inWorkspace = result === "shown" || result === "hidden";
    if (result === "hidden") dismissals += 1;
    return result === "shown" || result === "hidden" ? result : "window";
  } catch {
    // A failed compositor call may have moved the window before reporting an error.
    reconcileOnNextLaunch = true;
    return "window";
  }
}

type InboxDismissal = "window" | "hidden" | "failed";

export function dismissInbox(): Promise<InboxDismissal> {
  if (quitting) return Promise.resolve("hidden");
  return enqueue(hideInbox);
}

async function hideInbox(): Promise<InboxDismissal> {
  if (!inWorkspace && !reconcileOnNextLaunch) return "window";
  try {
    inWorkspace = await InboxWorkspace.hide();
    if (inWorkspace) {
      dismissals += 1;
      return "hidden";
    }
    return "window";
  } catch {
    reconcileOnNextLaunch = true;
    return "failed";
  }
}

// A transition may enqueue another one while Hyprland is answering. Wait
// for the last operation before deciding where a confirmed link belongs.
async function settledPlacement(): Promise<void> {
  let queued: Promise<void>;
  do {
    queued = placement;
    await queued;
  } while (queued !== placement);
}

/** A dismissed inbox cancels a pending handoff. Only a completed launch reports opened. */
export async function openInboxLink(url: string): Promise<OpenUrlResult | undefined> {
  if (quitting) throw new Error("Omamail is quitting");
  const dismissal = dismissals;
  await settledPlacement();
  if (quitting || dismissals !== dismissal) return;
  if (!inWorkspace && !reconcileOnNextLaunch) return openUrl(url);
  // Native delivery can succeed even when a compositor call or an ACK fails.
  // Quit must wait for an attempted handoff before releasing its window.
  mayHaveCompanion = true;
  if (await InboxWorkspace.openLink(url)) return { opened: true };
  await settledPlacement();
  if (quitting || dismissals !== dismissal) return;
  return openUrl(url);
}

export async function releaseCompanion(): Promise<void> {
  quitting = true;
  await placement;
  if (mayHaveCompanion) await InboxWorkspace.release();
}
