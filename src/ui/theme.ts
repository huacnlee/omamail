// The app's palettes and the Theme setting (docs/DESIGN.md, "Visual language
// v2"). Omamail draws with its own NsVim-style pair by default, "ink" (dark)
// and "paper" (light); the Omarchy mode follows the desktop's palette, as the
// Qt client did. Settings → Appearance → Theme picks System / Light / Dark /
// Omarchy; with no choice stored, an Omarchy desktop gets Omarchy and every
// other system gets System (paper or ink by the system's appearance).
//
// Every role exists in every palette. nsh-omarchy's palettes set only its own
// roles (and replace the tokens whole), so in the Omarchy mode the roles it
// lacks are filled from the nearest semantic role it has, each time it
// applies one, and the radius and mono family are set over it.
//
// Type: interface and message text are the system's sans (`font-sans` is
// left to the system); key caps, times, counts and versions are `font-mono`,
// which follows Omarchy's `[font] family` where shell.toml names one.
//
// On macOS and iOS the System, Light and Dark modes draw Apple's look
// (`appleLook()`): the system's neutrals and blue, rounder corners, and
// Liquid Glass on what floats (Glass.tsx). Omarchy stays a choice there.
import { cleanup, effect, platform, setColorScheme, setTheme, signal, token, untracked } from "nsh";
import { Omarchy } from "nsh-omarchy";

export type ThemeMode = "system" | "light" | "dark" | "omarchy";
export const THEME_MODES: ThemeMode[] = ["system", "light", "dark", "omarchy"];

/** Corners of controls, panels and popups. */
export const RADIUS_TOKEN = "2px";
/** The same corners in Apple's look. */
export const APPLE_RADIUS_TOKEN = "7px";
/** The generic family `font-mono` ends in. */
export const MONO_FALLBACK = "monospace";

type Palette = Record<string, string>;

/** Dark "ink": NsVim's editor theme, dark. */
export const INK: Palette = {
  background: "#0E1016",
  foreground: "#D6DAE4",
  muted: "#0A0C11",
  "muted-foreground": "#8B93A6",
  "surface-raised": "#151925",
  border: "#232838",
  /** Structural lines between the window's regions: a hair above the background, below `border`. */
  divider: "#171A24",
  "rule-strong": "#2E3448",
  "text-faint": "#7C8497",
  primary: "#6C9EFF",
  "primary-hover": "#8DB4FF",
  "primary-foreground": "#0A0C11",
  selection: "#2A3150",
  destructive: "#F2777A",
  danger: "#F2777A",
  warning: "#E5C07B",
  success: "#A7D46F",
  violet: "#C39BFF",
  orange: "#FFA266",
  cyan: "#5ED3D3",
  // shadcn's and Omarchy's roles, from the ones above.
  card: "#0E1016",
  "card-foreground": "#D6DAE4",
  popover: "#0E1016",
  "popover-foreground": "#D6DAE4",
  secondary: "#151925",
  "secondary-foreground": "#D6DAE4",
  accent: "#151925",
  "accent-foreground": "#D6DAE4",
  input: "#232838",
  ring: "#6C9EFF",
  sidebar: "#0A0C11",
  "sidebar-foreground": "#D6DAE4",
  surface: "#0E1016",
  inset: "#0A0C11",
  bright: "#F2F4F8",
  "on-accent": "#0A0C11",
  "text-secondary": "#8B93A6",
  "omarchy-accent": "#6C9EFF",
  "chart-1": "#6C9EFF",
  "chart-2": "#C39BFF",
  "chart-3": "#5ED3D3",
  "chart-4": "#E5C07B",
  "chart-5": "#A7D46F",
  "ansi-0": "#232838",
  "ansi-1": "#F2777A",
  "ansi-2": "#A7D46F",
  "ansi-3": "#E5C07B",
  "ansi-4": "#6C9EFF",
  "ansi-5": "#C39BFF",
  "ansi-6": "#5ED3D3",
  "ansi-7": "#8B93A6",
  "ansi-8": "#2E3448",
  "ansi-9": "#FF9497",
  "ansi-10": "#BFE38E",
  "ansi-11": "#FFA266",
  "ansi-12": "#8DB4FF",
  "ansi-13": "#D5B8FF",
  "ansi-14": "#86E2E2",
  "ansi-15": "#D6DAE4",
  // hue.ts: one color for each kind of thing, never for a state.
  "hue-blue": "#6C9EFF",
  "hue-cyan": "#5ED3D3",
  "hue-mint": "#7FD6A0",
  "hue-lime": "#A7D46F",
  "hue-amber": "#E5C07B",
  "hue-orange": "#FFA266",
  "hue-rose": "#F2777A",
  "hue-magenta": "#E08FE0",
  "hue-violet": "#C39BFF",
  "hue-slate": "#8B93A6",
  /** A starred message's mark: the accent, amber in Apple's look. */
  star: "#6C9EFF",
};

/** Light "paper": NsVim's editor theme, light. */
export const PAPER: Palette = {
  background: "#FAFAF7",
  foreground: "#1F2330",
  muted: "#F0F0EB",
  "muted-foreground": "#5B6273",
  "surface-raised": "#EAEAE4",
  border: "#D9D9D2",
  divider: "#E9E9E4",
  "rule-strong": "#C4C4BC",
  "text-faint": "#626877",
  primary: "#2F5FD0",
  "primary-hover": "#244DB0",
  "primary-foreground": "#FFFFFF",
  selection: "#D3DDF8",
  destructive: "#B83A3E",
  danger: "#B83A3E",
  warning: "#8A6200",
  success: "#39761D",
  violet: "#7A3FC8",
  orange: "#AB5019",
  cyan: "#0E7575",
  card: "#FAFAF7",
  "card-foreground": "#1F2330",
  popover: "#FAFAF7",
  "popover-foreground": "#1F2330",
  secondary: "#EAEAE4",
  "secondary-foreground": "#1F2330",
  accent: "#EAEAE4",
  "accent-foreground": "#1F2330",
  input: "#D9D9D2",
  ring: "#2F5FD0",
  sidebar: "#F0F0EB",
  "sidebar-foreground": "#1F2330",
  surface: "#FAFAF7",
  inset: "#F0F0EB",
  bright: "#0F121A",
  "on-accent": "#FFFFFF",
  "text-secondary": "#5B6273",
  "omarchy-accent": "#2F5FD0",
  "chart-1": "#2F5FD0",
  "chart-2": "#7A3FC8",
  "chart-3": "#0E7575",
  "chart-4": "#8A6200",
  "chart-5": "#39761D",
  "ansi-0": "#1F2330",
  "ansi-1": "#B83A3E",
  "ansi-2": "#39761D",
  "ansi-3": "#8A6200",
  "ansi-4": "#2F5FD0",
  "ansi-5": "#7A3FC8",
  "ansi-6": "#0E7575",
  "ansi-7": "#5B6273",
  "ansi-8": "#626877",
  "ansi-9": "#D0484C",
  "ansi-10": "#4A8F2A",
  "ansi-11": "#AB5019",
  "ansi-12": "#4A78E0",
  "ansi-13": "#9058DC",
  "ansi-14": "#178A8A",
  "ansi-15": "#0F121A",
  "hue-blue": "#2F5FD0",
  "hue-cyan": "#0E7575",
  "hue-mint": "#1D7550",
  "hue-lime": "#39761D",
  "hue-amber": "#8A6200",
  "hue-orange": "#AB5019",
  "hue-rose": "#B83A3E",
  "hue-magenta": "#9A3A9A",
  "hue-violet": "#7A3FC8",
  "hue-slate": "#5B6273",
  star: "#2F5FD0",
};

/** Dark in Apple's look: the system's dark grays and blue. */
export const APPLE_DARK: Palette = {
  ...INK,
  background: "#1C1C1E",
  foreground: "#EBEBF0",
  muted: "#161618",
  "muted-foreground": "#A1A1A8",
  "surface-raised": "#2C2C2E",
  border: "#38383B",
  divider: "#2A2A2C",
  "rule-strong": "#4A4A4F",
  "text-faint": "#8E8E93",
  primary: "#0A84FF",
  "primary-hover": "#3395FF",
  "primary-foreground": "#FFFFFF",
  selection: "#1D3A5F",
  destructive: "#FF6961",
  danger: "#FF6961",
  warning: "#FFD426",
  success: "#30DB5B",
  violet: "#DA8FFF",
  orange: "#FFB340",
  cyan: "#70D7FF",
  card: "#1C1C1E",
  "card-foreground": "#EBEBF0",
  popover: "#262629",
  "popover-foreground": "#EBEBF0",
  secondary: "#2C2C2E",
  "secondary-foreground": "#EBEBF0",
  accent: "#2C2C2E",
  "accent-foreground": "#EBEBF0",
  input: "#38383B",
  ring: "#0A84FF",
  sidebar: "#161618",
  "sidebar-foreground": "#EBEBF0",
  surface: "#262629",
  inset: "#161618",
  bright: "#FFFFFF",
  "on-accent": "#FFFFFF",
  "text-secondary": "#A1A1A8",
  "omarchy-accent": "#0A84FF",
  "chart-1": "#0A84FF",
  "chart-2": "#DA8FFF",
  "chart-3": "#70D7FF",
  "chart-4": "#FFD426",
  "chart-5": "#30DB5B",
  "hue-blue": "#5EA8FF",
  "hue-cyan": "#5CCBEB",
  "hue-mint": "#5FD6A2",
  "hue-lime": "#A9D66B",
  "hue-amber": "#F9C04F",
  "hue-orange": "#FF9A5C",
  "hue-rose": "#FF7AA5",
  "hue-magenta": "#E38BEC",
  "hue-violet": "#B79BFF",
  "hue-slate": "#A3B1D1",
  star: "#F9C04F",
  // A calendar's color is one of the hues.
  "ansi-1": "#FF7AA5",
  "ansi-2": "#5FD6A2",
  "ansi-3": "#F9C04F",
  "ansi-4": "#5EA8FF",
  "ansi-5": "#E38BEC",
  "ansi-6": "#5CCBEB",
};

/** Light in Apple's look: white pages on the system's light grays. */
export const APPLE_LIGHT: Palette = {
  ...PAPER,
  background: "#FFFFFF",
  foreground: "#1D1D1F",
  muted: "#F5F5F7",
  "muted-foreground": "#65656A",
  "surface-raised": "#ECECEF",
  border: "#DCDCE0",
  divider: "#E8E8EB",
  "rule-strong": "#C3C3C8",
  "text-faint": "#6C6C71",
  primary: "#006EDB",
  "primary-hover": "#005FBE",
  "primary-foreground": "#FFFFFF",
  selection: "#D9E8FB",
  destructive: "#D70015",
  danger: "#D70015",
  warning: "#8A5A00",
  success: "#1E7B34",
  violet: "#8944AB",
  orange: "#B63000",
  cyan: "#006A99",
  card: "#FFFFFF",
  "card-foreground": "#1D1D1F",
  popover: "#FFFFFF",
  "popover-foreground": "#1D1D1F",
  secondary: "#ECECEF",
  "secondary-foreground": "#1D1D1F",
  accent: "#ECECEF",
  "accent-foreground": "#1D1D1F",
  input: "#DCDCE0",
  ring: "#006EDB",
  sidebar: "#F5F5F7",
  "sidebar-foreground": "#1D1D1F",
  surface: "#FFFFFF",
  inset: "#F5F5F7",
  bright: "#000000",
  "on-accent": "#FFFFFF",
  "text-secondary": "#65656A",
  "omarchy-accent": "#006EDB",
  "chart-1": "#006EDB",
  "chart-2": "#8944AB",
  "chart-3": "#006A99",
  "chart-4": "#8A5A00",
  "chart-5": "#1E7B34",
  "hue-blue": "#0066CC",
  "hue-cyan": "#00708B",
  "hue-mint": "#0F774A",
  "hue-lime": "#4D730F",
  "hue-amber": "#985B00",
  "hue-orange": "#B33F0E",
  "hue-rose": "#C41B55",
  "hue-magenta": "#A032A8",
  "hue-violet": "#7044D6",
  "hue-slate": "#56658E",
  star: "#B96F00",
  // A calendar's color is one of the hues.
  "ansi-1": "#C41B55",
  "ansi-2": "#0F774A",
  "ansi-3": "#985B00",
  "ansi-4": "#0066CC",
  "ansi-5": "#A032A8",
  "ansi-6": "#00708B",
};

/** Every role a palette has: the app reads only these. */
export const ROLES = Object.keys(INK);

/**
 * Roles nsh-omarchy's palettes may lack, each with the roles it is filled
 * from in the Omarchy mode, nearest first (by meaning, and for the terminal
 * colors by hue: a "blue" calendar stays blue). A role named here may be
 * filled from one filled before it in the same pass. Every other role is
 * one of nsh-omarchy's own.
 */
export const OMARCHY_FALLBACK: Record<string, string[]> = {
  "surface-raised": ["accent", "surface", "card"],
  "rule-strong": ["input", "border"],
  // Omarchy's look keeps its strong structural lines: the divider is the border.
  divider: ["border"],
  "text-faint": ["text-secondary", "muted-foreground"],
  "primary-hover": ["primary", "omarchy-accent"],
  sidebar: ["inset", "muted"],
  "ansi-0": ["inset", "muted", "background"],
  "ansi-1": ["danger", "destructive"],
  "ansi-2": ["success"],
  "ansi-3": ["warning"],
  "ansi-4": ["primary", "chart-1"],
  "ansi-5": ["violet", "chart-2"],
  "ansi-6": ["cyan", "chart-3"],
  "ansi-7": ["foreground"],
  "ansi-8": ["text-secondary"],
  "ansi-9": ["ansi-1", "danger", "destructive"],
  "ansi-10": ["ansi-2", "success"],
  "ansi-11": ["ansi-3", "warning"],
  "ansi-12": ["ansi-4", "primary", "chart-1"],
  "ansi-13": ["ansi-5", "violet", "chart-2"],
  "ansi-14": ["ansi-6", "cyan", "chart-3"],
  "ansi-15": ["foreground"],
  violet: ["ansi-5", "chart-2", "primary"],
  orange: ["ansi-11", "warning"],
  cyan: ["ansi-6", "chart-3", "primary"],
  "hue-blue": ["ansi-4", "primary"],
  "hue-cyan": ["cyan"],
  "hue-mint": ["success"],
  "hue-lime": ["ansi-10", "success"],
  "hue-amber": ["warning"],
  "hue-orange": ["orange"],
  "hue-rose": ["danger"],
  "hue-magenta": ["ansi-13", "violet"],
  "hue-violet": ["violet"],
  "hue-slate": ["text-secondary"],
  star: ["primary"],
};

/** The theme file of the app's own palettes: Ink and Paper (what theme.json holds), or with `apple` Apple's look. */
export function ownTheme(mono: string, apple = false): { cssVars: { theme: Palette; light: Palette; dark: Palette } } {
  return {
    cssVars: {
      theme: { radius: apple ? APPLE_RADIUS_TOKEN : RADIUS_TOKEN, "font-mono": mono },
      light: { ...(apple ? APPLE_LIGHT : PAPER) },
      dark: { ...(apple ? APPLE_DARK : INK) },
    },
  };
}

/**
 * A complete palette from the one an Omarchy palette left in the tokens
 * (`read`). A missing role takes the first of its fallbacks that the
 * palette has, or that another fallback resolves to (chains resolve in
 * any order: `violet` → `ansi-5` → `chart-2`); a cycle ends at the next
 * fallback.
 */
export function completeOmarchy(read: (name: string) => string | undefined): Palette {
  const out: Palette = {};
  const resolving = new Set<string>();
  const resolve = (name: string): string | undefined => {
    if (out[name]) return out[name];
    const own = read(name);
    if (own) return (out[name] = own);
    if (resolving.has(name)) return undefined;
    resolving.add(name);
    let found: string | undefined;
    for (const from of OMARCHY_FALLBACK[name] ?? []) {
      found = resolve(from);
      if (found) break;
    }
    resolving.delete(name);
    if (found) out[name] = found;
    return found;
  };
  for (const name of ROLES) {
    // A role nothing fills keeps a readable value rather than none.
    if (!resolve(name)) out[name] = read("foreground") ?? INK[name];
  }
  return out;
}

// ---- The setting -------------------------------------------------------------

const chosen = signal<ThemeMode | null>(null);
const omarchyDesktop = signal(false);
const mono = signal(MONO_FALLBACK);

/** The Theme setting in effect (reactive): the stored choice, else the default. */
export function themeMode(): ThemeMode {
  return chosen() ?? defaultThemeMode();
}

/** Whether this system's own style is Apple's: macOS and iOS. Fixed for the run. */
const APPLE_SYSTEM = platform.os === "macos" || platform.os === "ios";

/**
 * Whether the app draws Apple's look (reactive): on macOS and iOS, unless the
 * Theme setting is Omarchy. Elsewhere, and in the Omarchy mode, it is Omamail's
 * flat one.
 */
export function appleLook(): boolean {
  return APPLE_SYSTEM && themeMode() !== "omarchy";
}

/** Omarchy on an Omarchy desktop, System elsewhere (reactive). */
export function defaultThemeMode(): ThemeMode {
  return omarchyDesktop() ? "omarchy" : "system";
}

/** The Theme setting: a mode, or `null` for the default. Applies at once where `startTheme` runs. */
export function setThemeMode(mode: ThemeMode | null): void {
  chosen.set(mode);
}

/** Whether this is an Omarchy desktop (reactive). */
export function isOmarchyDesktop(): boolean {
  return omarchyDesktop();
}

/** Marks this as an Omarchy desktop or not (font.ts, from shell.toml; tests). */
export function setOmarchyDesktop(on: boolean): void {
  if (untracked(omarchyDesktop) !== on) omarchyDesktop.set(on);
}

/** The family list `font-mono` draws in (reactive). */
export function monoFamily(): string {
  return mono();
}

/** Sets `font-mono`'s family list (font.ts, from Omarchy's `[font] family`). */
export function setMonoFamily(family: string): void {
  if (untracked(mono) !== family) mono.set(family);
}

const read = token as unknown as (name: string) => string | number | undefined;
function readColor(name: string): string | undefined {
  const v = read(name);
  return typeof v === "string" && v !== "" ? v : undefined;
}

let started = false;
/** The tokens hold one of the app's own palettes, set here. */
let ownTokens = false;
const ready = signal(false);

/**
 * Whether the palette with every role is in the tokens (reactive). True from
 * the start in the own palettes; in the Omarchy mode, once its palette has
 * arrived and been filled (nsh-omarchy's palette reaches the tokens a
 * message after it is asked for, without the app's roles). A root that
 * mounts its content only once this is true has no frame without a role:
 * `<If when={themeReady()}>`. A live switch keeps it true.
 */
export function themeReady(): boolean {
  return ready();
}

/**
 * Draws the app in the Theme setting's palette and keeps it so as the
 * setting, the desktop's palette and Omarchy's family change. Call once in
 * the root component (followOmarchyFont calls it).
 */
export function startTheme(): void {
  if (started) return;
  started = true;
  cleanup(() => {
    started = false;
    ready.set(false);
  });

  // The mode and the mono family: the own palettes, or Omarchy's. The first
  // palette is applied now, before the root's views exist, so the first frame
  // already has every role (an effect runs only after rendering); the effect
  // applies later changes of the setting.
  const apply = (mode: ThemeMode, family: string) => {
    if (mode === "omarchy") {
      Omarchy.followSystem();
      // From one of the own palettes there is nothing of Omarchy's to fill yet:
      // the watch below fills its palette as it arrives.
      if (!ownTokens) fillOmarchy();
      ownTokens = false;
    } else {
      Omarchy.stopFollowing();
      setTheme(ownTheme(family, untracked(appleLook)));
      ownTokens = true;
      setColorScheme(mode);
    }
  };
  untracked(() => {
    const mode = themeMode();
    apply(mode, mono());
    if (mode !== "omarchy") ready.set(true);
    else {
      // Never held for long: a palette that reports no change still shows.
      const id = setTimeout(() => ready.set(true), 300);
      cleanup(() => clearTimeout(id));
    }
  });
  let first = true;
  effect(() => {
    const mode = themeMode();
    const family = mono();
    if (first) {
      first = false;
      return;
    }
    untracked(() => apply(mode, family));
  });

  // An nsh-omarchy palette (the Omarchy mode, or an explicit
  // `Omarchy.applyTheme`) replaces the tokens whole, without the roles it
  // lacks: fill them in the turn its tokens arrive. `onChange` tells of a
  // new palette; the watch below also covers one applied again (no change
  // is told then). The tokens reach TS one message after nsh-omarchy sets
  // them, so the core draws that one update without the filled roles.
  const stop = Omarchy.onChange(() =>
    untracked(() => {
      fillOmarchy();
      if (!ready()) ready.set(true);
    }),
  );
  cleanup(stop);
  effect(() => {
    const raised = readColor("surface-raised");
    const family = read("font-mono");
    const radius = read("radius");
    for (const name of ["background", "foreground", "primary", "border"]) read(name);
    if (complete(raised, family, radius)) return;
    untracked(fillOmarchy);
  });
}

/** The radius of the look being drawn. */
function radiusToken(): string {
  return untracked(appleLook) ? APPLE_RADIUS_TOKEN : RADIUS_TOKEN;
}

/** The tokens hold every role, the look's radius and the mono family. */
function complete(raised: string | undefined, family: unknown, radius: unknown): boolean {
  return !!raised && family === untracked(mono) && radius === Number.parseFloat(radiusToken());
}

function fillOmarchy(): void {
  if (complete(readColor("surface-raised"), read("font-mono"), read("radius"))) return;
  // The tokens are an nsh-omarchy palette: keep its colors, fill the rest.
  const palette = completeOmarchy(readColor);
  setTheme({ cssVars: { theme: { ...palette, radius: radiusToken(), "font-mono": untracked(mono) } } });
}

/**
 * nsh-omarchy's `Omarchy` as the app's code sees it (src/ui's export). The
 * ui layer owns the palette, so `followSystem()` starts the Theme setting
 * (`startTheme`): the own palettes, or Omarchy's in the Omarchy mode, with
 * every role before the first frame. nsh-omarchy's own `followSystem`
 * applied its palette a message after the root's views were made, without
 * the app's roles. The rest is nsh-omarchy's: `applyTheme` draws a built-in
 * palette (its roles filled a frame later), `stopFollowing`, `current`,
 * `shortcutLabel`, `onChange`.
 */
export const AppOmarchy: typeof Omarchy = {
  followSystem: () => startTheme(),
  stopFollowing: () => Omarchy.stopFollowing(),
  applyTheme: (name) => Omarchy.applyTheme(name),
  current: () => Omarchy.current(),
  shortcutLabel: (keys) => Omarchy.shortcutLabel(keys),
  onChange: (listener) => Omarchy.onChange(listener),
};
