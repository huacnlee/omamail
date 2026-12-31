// Toasts with nsh-omarchy's look and API on nsh/base, so their text, icons
// and padding follow Omarchy's base size (nsh-omarchy draws them at Rust
// constants). `Toaster`, `toast()` and `dismissToast()` take what
// nsh-omarchy's do, so features compile unchanged.
//
// nsh/base owns the behavior: `ToastManager` keeps each toast's lifecycle and
// timeout on the engine's clock, `ToastStack` stacks them at the bottom
// right, expands under the pointer (which pauses every timeout) and hears
// Escape, and `Toast` swipes away and is read to screen readers as it shows.
// This file keeps the store and draws each notice (Visual language v2): a
// 340pt card (surface, one border, 2pt corners, a shadow), the kind's icon in
// its color, the title 13pt semibold bright, the description 12pt muted, a
// bordered action in primary text, and a close button.
import { Overlay, Text, View, cleanup, signal, untracked, type Signal } from "nsh";
import { Button as BaseButton, Toast as BaseToast, ToastManager, ToastStack, type ToastEntry, type ToastMotion } from "nsh/base";
import { scaled } from "./font";
import { glassy, glassStyle, surfaceClass } from "./Glass";
import { Icon, type IconKey } from "./Icon";
import { touchUI } from "./touch";
import { cx } from "./tokens";

/** Milliseconds a toast stays unless it sets its own `timeout` (an error stays until dismissed). */
export const TOAST_TIMEOUT = 6000;

/** What a toast is about: its icon and color. */
export type ToastKind = "info" | "success" | "warning" | "error";

/** A notice for `toast`. */
export interface Toast {
  /** The notice ("Settings saved"). */
  title: string;
  /** Secondary text under the title. */
  description?: string;
  /** What it is about: its icon and color (default `info`). */
  kind?: ToastKind;
  /** A button that runs `onAction`, then dismisses the toast. */
  action?: { label: string; onAction: () => void };
  /** Milliseconds it stays (default `TOAST_TIMEOUT`; an error stays); `null` stays until dismissed. */
  timeout?: number | null;
  /** Names it: toasting an id that is shown replaces that toast. */
  id?: string;
}

/** nsh-omarchy's name for the same shape. */
export type ToastOptions = Toast;

const VISIBLE = 3;
/** A phone's toast: 12pt from the screen's sides, clear of the 44pt bottom toolbar. */
const PHONE_GUTTER = 12;
const PHONE_TOOLBAR = 44;
const WIDTH = 340;
const TICK_MS = 50;
const DURATION = 140; // nsh-omarchy DURATION_BASE
const FAST = "duration-[90ms]"; // DURATION_FAST

const KIND: Record<ToastKind, { icon: IconKey; color: string }> = {
  info: { icon: "info", color: "text-primary" },
  success: { icon: "success", color: "text-success" },
  warning: { icon: "warning", color: "text-warning" },
  error: { icon: "error", color: "text-danger" },
};

/** A toast as the store keeps it: the app's id and the notice. */
interface Shown {
  id: string;
  toast: Toast;
}

// ---- The store --------------------------------------------------------------
// New toasts go to the newest mounted Toaster: a detached compose window
// mounts its own, and closing it hands toasts back to the one before. Timed
// replacements get a new key and timeout; a persistent notice updates in
// place so its countdown does not replay the entrance motion.

interface Store {
  manager: ToastManager;
  /** The stack's entries to draw, oldest first. */
  shown: ReturnType<typeof signal<ToastEntry[]>>;
  /** The stack is expanded: timeouts stand still. */
  paused: boolean;
  timer: number | null;
}

/** The mounted Toasters, oldest first; the last one shows new toasts. */
const stores: Store[] = [];
/** The key shown for each app id. */
const keys = new Map<string, string>();
/** Each key's toast: the manager keeps plain data, not the action's function. */
const notices = new Map<string, Signal<Shown>>();
/** Toasts shown before a Toaster mounted. */
let pending: Shown[] = [];
let count = 0;

function current(): Store | null {
  return stores[stores.length - 1] ?? null;
}

function nextKey(): string {
  count += 1;
  return `toast-${count}`;
}

function timeoutOf(t: Toast): number | null {
  if (t.timeout !== undefined) return t.timeout === null ? null : Math.max(0, t.timeout);
  return t.kind === "error" ? null : TOAST_TIMEOUT;
}

function sync(s: Store): void {
  s.shown.set(s.manager.visible(VISIBLE));
}

/** Advances the lifecycle every tick while any toast is mounted, then stops. */
function tick(s: Store): void {
  if (s.timer !== null) return;
  s.timer = setInterval(() => {
    const advanced = s.manager.advance(s.paused);
    for (const gone of advanced.removed) {
      forget(gone.id);
      notices.delete(gone.id);
    }
    if (advanced.changed) sync(s);
    if (s.manager.isEmpty()) stop(s);
  }, TICK_MS);
}

function stop(s: Store): void {
  if (s.timer !== null) clearInterval(s.timer);
  s.timer = null;
}

function place(s: Store, shown: Shown): void {
  const old = keys.get(shown.id);
  if (old !== undefined) {
    const notice = notices.get(old);
    const active = s.manager.entries().some((e) => e.id === old && e.status !== "ending");
    if (active && notice && timeoutOf(notice().toast) === null && timeoutOf(shown.toast) === null) {
      notice.set(shown);
      return;
    }
    dismissIn(old);
  }
  const key = nextKey();
  keys.set(shown.id, key);
  notices.set(key, signal(shown));
  s.manager.push(key, null, { timeout: timeoutOf(shown.toast) });
  sync(s);
  tick(s);
}

/** Shows `toast` in the app's `Toaster` (or once one mounts): its id, for `dismissToast`. */
export function toast(t: Toast): string {
  const id = t.id ?? nextKey();
  const shown = { id, toast: t };
  const store = current();
  if (store) place(store, shown);
  else pending = [...pending.filter((p) => p.id !== id), shown];
  return id;
}

/** Dismisses the toast `id` (nothing when it is not shown). */
export function dismissToast(id: string): void {
  if (stores.length === 0) {
    pending = pending.filter((p) => p.id !== id);
    return;
  }
  const key = keys.get(id);
  if (key === undefined) return;
  keys.delete(id);
  dismissIn(key);
}

/** Dismisses `key` in whichever Toaster shows it. */
function dismissIn(key: string): void {
  for (const s of stores) if (s.manager.dismiss(key)) sync(s);
}

/** Drops the app id that points at `key`. */
function forget(key: string): void {
  for (const [id, k] of keys) if (k === key) keys.delete(id);
}

function dismissKey(key: string): void {
  forget(key);
  dismissIn(key);
}

function dismissNewest(s: Store): void {
  const newest = s.manager.entries().filter((e) => e.status !== "ending").pop();
  if (newest) dismissKey(newest.id);
}

// ---- The view ---------------------------------------------------------------

function motion(): ToastMotion {
  return { duration: DURATION, exitDuration: DURATION, collapsedPeek: scaled(8), expandedGap: scaled(8) };
}

export interface ToasterProps {
  testID?: string;
  /** The height of the bars along the window's bottom, which hold buttons the notices must not cover (points at base size 14; default 0). */
  bottomInset?: number;
}

/**
 * Where toasts show: the window's bottom right. Place it once, at the root,
 * after the content. The pointer on the stack expands it and pauses every
 * timeout; Escape dismisses the newest, a swipe right or its close button
 * one; screen readers read each as it shows.
 */
export function Toaster(props: ToasterProps) {
  const s: Store = { manager: new ToastManager(motion()), shown: signal<ToastEntry[]>([]), paused: false, timer: null };
  stores.push(s);
  const early = pending;
  pending = [];
  for (const shown of early) place(s, shown);
  cleanup(() => {
    stop(s);
    const at = stores.indexOf(s);
    if (at >= 0) stores.splice(at, 1);
    // Only this Toaster's notices go; another window's stay live.
    for (const entry of s.manager.entries()) {
      forget(entry.id);
      notices.delete(entry.id);
    }
    s.manager.dispose();
  });
  // A phone's toasts span the screen less 12pt a side, above the bottom
  // toolbar and the home indicator, as iOS places a banner over its toolbar.
  const touch = touchUI();
  return (
    <Overlay
      testID={props.testID}
      class={touch ? "pb-[env(safe-area-inset-bottom)]" : undefined}
      style={
        touch
          ? // Its safe-area padding lies over the toolbar: only the toasts take touches.
            { left: PHONE_GUTTER, right: PHONE_GUTTER, bottom: PHONE_TOOLBAR + PHONE_GUTTER, pointerEvents: "box-none" }
          : { right: scaled(16), bottom: scaled(16 + (props.bottomInset ?? 0)), width: scaled(WIDTH), maxWidth: "100%" }
      }
    >
      <ToastStack
        placement={touch ? "bottomCenter" : "bottomRight"}
        motion={motion()}
        class="w-full"
        onExpandedChange={(e) => (s.paused = e.expanded)}
        onCancel={() => dismissNewest(s)}
      >
        <Each of={s.shown()} key={(e) => e.id}>
          {(entry) => (touch ? <PhoneNotice entry={entry} /> : <Notice entry={entry} />)}
        </Each>
      </ToastStack>
    </Overlay>
  );
}

function Notice(props: { entry: () => ToastEntry }) {
  const key = untracked(() => props.entry().id);
  const notice = notices.get(key)!;
  const id = untracked(() => notice().id);
  const t = () => notice().toast;
  const kind = () => KIND[t().kind ?? "info"];
  const spoken = () => t().description ? `${t().title}. ${t().description}` : t().title;
  return (
    <BaseToast
      testID={`toast-${id}`}
      transitionStatus={props.entry().status}
      accessibilityLabel={spoken()}
      onDismissRequest={() => dismissKey(key)}
      // On mobile and in Apple's look a banner of Liquid Glass, as iOS 26 draws one.
      class={cx("flex-row w-full shadow-md text-foreground transition-all duration-[140ms]", surfaceClass("border border-border rounded-(--radius) bg-surface"))}
      style={glassy() ? glassStyle(20) : undefined}
      startingClass={cx("opacity-0 translate-y-2")}
      endingClass={cx("opacity-0 translate-x-4")}
      swipingClass="transition-none"
    >
      <View style={{ paddingLeft: scaled(12), paddingTop: scaled(14) }}>
        <Icon name={kind().icon} size={16} class={kind().color} />
      </View>
      <View
        class="flex-1"
        style={{ minWidth: 0, gap: scaled(4), paddingVertical: scaled(12), paddingLeft: scaled(8) }}
      >
        <Text class={`text-[${scaled(13)}px] font-semibold text-bright`}>{t().title}</Text>
        <If when={t().description}>
          <Text class={`text-[${scaled(12)}px] text-text-secondary`}>{t().description}</Text>
        </If>
        <If when={t().action}>
          <View class="flex-row" style={{ paddingTop: scaled(4) }}>
            <BaseButton
              testID={`toast-${id}-action`}
              accessibilityLabel={t().action!.label}
              onPress={() => {
                t().action!.onAction();
                dismissKey(key);
              }}
              class={cx(
                "flex-row items-center justify-center rounded-(--radius) border border-border",
                `transition-colors ${FAST} hover:bg-surface-raised active:bg-selection`,
                "focus-visible:border-primary",
              )}
              style={{ height: scaled(26), paddingHorizontal: scaled(12) }}
            >
              <Text class={`text-[${scaled(13)}px] text-primary`}>{t().action!.label}</Text>
            </BaseButton>
          </View>
        </If>
      </View>
      <View style={{ padding: scaled(4) }}>
        <BaseButton
          testID={`toast-${id}-close`}
          accessibilityLabel="Dismiss notification"
          onPress={() => dismissKey(key)}
          class={cx(
            "items-center justify-center rounded-(--radius) border border-transparent",
            `transition-colors ${FAST} hover:bg-surface-raised active:bg-selection`,
            "focus-visible:border-primary",
          )}
          style={{ width: scaled(24), height: scaled(24) }}
        >
          <Icon name="close" size={16} class="text-text-secondary" />
        </BaseButton>
      </View>
    </BaseToast>
  );
}

/** A phone's toast: one glass banner row, the kind's icon, the text, then the
 * action as a 44pt text button at the end (iOS's "Undo"), no bordered box.
 * A swipe or its timeout takes it away; only a toast that stays (an error)
 * keeps a close button. */
function PhoneNotice(props: { entry: () => ToastEntry }) {
  const key = untracked(() => props.entry().id);
  const notice = notices.get(key)!;
  const id = untracked(() => notice().id);
  const t = () => notice().toast;
  const kind = () => KIND[t().kind ?? "info"];
  const spoken = () => t().description ? `${t().title}. ${t().description}` : t().title;
  const stays = () => timeoutOf(t()) === null;
  return (
    <BaseToast
      testID={`toast-${id}`}
      transitionStatus={props.entry().status}
      accessibilityLabel={spoken()}
      onDismissRequest={() => dismissKey(key)}
      class={cx("flex-row items-center w-full shadow-md text-foreground transition-all duration-[140ms]", surfaceClass("border border-border rounded-(--radius) bg-surface"))}
      style={{ ...(glassy() ? glassStyle(22) : {}), minHeight: 52, paddingLeft: 16, paddingRight: 6, gap: 10 }}
      startingClass="opacity-0 translate-y-2"
      endingClass="opacity-0 translate-y-2"
      swipingClass="transition-none"
    >
      <Icon name={kind().icon} size={scaled(18)} class={kind().color} />
      <View class="flex-1" style={{ minWidth: 0, gap: 2, paddingVertical: 10 }}>
        <Text class={`text-[${scaled(14)}px] font-semibold text-bright line-clamp-2`}>{t().title}</Text>
        <If when={t().description}>
          <Text class={`text-[${scaled(13)}px] text-text-secondary line-clamp-2`}>{t().description}</Text>
        </If>
      </View>
      <If when={t().action}>
        <BaseButton
          testID={`toast-${id}-action`}
          accessibilityLabel={t().action!.label}
          onPress={() => {
            t().action!.onAction();
            dismissKey(key);
          }}
          class={cx("items-center justify-center rounded-full", `transition-colors ${FAST} active:bg-selection`, "focus-visible:border-primary")}
          style={{ minHeight: 44, minWidth: 44, paddingHorizontal: 12 }}
        >
          <Text class={`text-[${scaled(15)}px] font-semibold text-primary`}>{t().action!.label}</Text>
        </BaseButton>
      </If>
      <If when={stays()}>
        <BaseButton
          testID={`toast-${id}-close`}
          accessibilityLabel="Dismiss notification"
          onPress={() => dismissKey(key)}
          class={cx("items-center justify-center rounded-full", `transition-colors ${FAST} active:bg-selection`)}
          style={{ width: 44, height: 44 }}
        >
          <Icon name="close" size={scaled(16)} class="text-text-secondary" />
        </BaseButton>
      </If>
    </BaseToast>
  );
}
