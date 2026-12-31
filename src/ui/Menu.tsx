// Menus with nsh-omarchy's look on nsh/base, so the rows follow Omarchy's
// base size (nsh-omarchy draws its rows at Rust constants). The props are
// nsh-omarchy's: features keep `<MenuItem label icon shortcut checked danger
// disabled closeOnSelect onSelect />`, `<MenuLabel />`, `<MenuSeparator />`,
// and the `Menu` / `ContextMenu` around them.
//
// nsh/base owns the behavior: the trigger opens it (press, Return, Space,
// Down), arrows / Home / End / typeahead move between rows, Escape and a
// press outside close it, the focus goes back to the trigger. This file
// draws: the popup (surface, one border, 4pt padding, a short fade and rise),
// rows (the hover / cursor wash with accent text, the pressed fill, dimmed
// when disabled), the shortcut at the row's end as muted text (no key cap), an accent check on a
// checked row (kept invisible while unchecked so labels do not shift),
// a 1pt divider and a group heading.
//
// Where nsh/base shows a menu as a sheet at the bottom of the screen (phones,
// and tablets in a compact width), the sheet is drawn for touch instead: a
// floating Liquid Glass card inset from the edges, clear of the home indicator, 44pt rows
// (scaled) with larger glyphs and text, and no key caps (there is no keyboard
// to press them on).
import { keyCapLabel, keyCapParts } from "./Kbd";
import { horizontalSizeClass, platform, signal, Text, View, type JSX } from "nsh";
import { trackOverlay } from "./overlays-stack";
import {
  ContextMenu as BaseContextMenu,
  Menu as BaseMenu,
  MenuItem as BaseMenuItem,
  MenuSeparator as BaseMenuSeparator,
  Submenu as BaseSubmenu,
} from "nsh/base";
import { Icon as NshIcon } from "nsh-icon";
import * as L from "nsh-icon-lucide";
import { Omarchy, type IconName } from "nsh-omarchy";
import { scaled } from "./font";
import { glassy, glassStyle, surfaceClass } from "./Glass";
import { HUE_TEXT, type Hue } from "./hue";
import { icons, washedGlyph, type IconKey } from "./Icon";
import { appleLook } from "./theme";
import { cx, FILL, LINE, RADIUS, sizedBox, TEXT, TYPE } from "./tokens";

type Placement = "top" | "bottom" | "left" | "right";
type Align = "start" | "center" | "end";

// ---- The popup ---------------------------------------------------------------

/** Whether nsh/base shows menus as a sheet at the bottom of the screen: mobile in a compact width (reactive). */
export function menuIsSheet(): boolean {
  return !platform.desktop && horizontalSizeClass() === "compact";
}

/** The popup every menu here draws: popover fill, one border, a shadow, 4pt padding (glass on mobile and in Apple's look); as a sheet, a clear frame the full width holding a floating glass card (`SheetCard`). */
export function menuPopupClass(): string {
  if (menuIsSheet()) return cx("w-full px-2 pb-[calc(env(safe-area-inset-bottom)+8px)]", TEXT.body);
  return cx("min-w-[200px] p-1 shadow-md", surfaceClass(cx("bg-popover", RADIUS, LINE.border)), TEXT.body, MOTION);
}

/** The popup's glass (a popup, not a sheet: the sheet's card carries its own). */
export function menuPopupStyle() {
  return glassy() && !menuIsSheet() ? glassStyle(14) : undefined;
}

/** A sheet's floating card: iOS 26's Liquid Glass with continuous corners, inset from the screen's edges. */
function SheetCard(props: { children?: JSX.Element }) {
  return (
    <View class={cx("px-2 pt-2 pb-2", glassy() ? "" : cx("bg-popover border", LINE.border))} style={glassStyle(28)}>
      {props.children}
    </View>
  );
}
const MOTION = "transition duration-[180ms] ease-out motion-reduce:transition-none";
/** Its first and last frame: faded and 4pt up (in place under reduced motion). */
export const MENU_HIDDEN = "opacity-0 -translate-y-1 motion-reduce:opacity-100 motion-reduce:translate-y-0";

// ---- Menu and ContextMenu ------------------------------------------------------

export interface MenuProps {
  /** What opens it: a button usually. Press, Return, Space or Down open it. */
  trigger?: JSX.Element;
  /** `MenuItem`, `MenuSeparator`, `MenuLabel`: made on each opening. */
  children?: JSX.Element;
  /** Open (controlled): write back what `onOpenChange` asks for. Left out, the menu keeps it. */
  open?: boolean | null;
  /** The side of the trigger it opens on (below when left out). */
  placement?: Placement;
  /** How it lines up with the trigger (its start when left out). */
  align?: Align;
  /** It asks to open or close: the trigger, a chosen row, Escape or a press outside. */
  onOpenChange?: (event: { open: boolean }) => void;
  /** As a sheet: a heading over the rows (an account's address). Popups show none. */
  title?: string | null;
  testID?: string;
  class?: string;
}

/** The scrim behind a sheet, as the dialogs' (Dialog.tsx): the window taken toward `muted`. */
const SCRIM = "bg-muted/70";

/** The top of a sheet: a grab handle, and the menu's title when it has one. */
function SheetHead(props: { title?: string | null }) {
  return (
    <View class="items-center gap-2 pb-1">
      <View class="w-9 h-1 rounded-full bg-border" />
      <If when={props.title}>
        <Text class={cx(TEXT.caption, "self-stretch px-3 pb-1 line-clamp-1")}>{props.title}</Text>
      </If>
    </View>
  );
}

/** A dropdown menu on its trigger. */
export function Menu(props: MenuProps) {
  const shown = signal(false);
  const isOpen = () => props.open ?? shown();
  const setOpen = (open: boolean) => {
    shown.set(open);
    props.onOpenChange?.({ open });
  };
  trackOverlay(isOpen, () => setOpen(false));
  return (
    <BaseMenu
      testID={props.testID}
      class={props.class}
      open={isOpen()}
      placement={props.placement ?? "bottom"}
      align={props.align ?? "start"}
      offset={scaled(4)}
      margin={scaled(8)}
      popupClass={menuPopupClass()}
      popupStyle={menuPopupStyle()}
      popupStartingClass={MENU_HIDDEN}
      popupEndingClass={MENU_HIDDEN}
      backdropClass={SCRIM}
      onOpenChange={(e) => setOpen(e.open)}
      trigger={props.trigger}
    >
      <If when={menuIsSheet()} else={props.children}>
        <SheetCard>
          <SheetHead title={props.title} />
          {props.children}
        </SheetCard>
      </If>
    </BaseMenu>
  );
}

export interface ContextMenuProps {
  /** The menu's rows: `MenuItem`, `MenuSeparator`, `MenuLabel`. */
  menu?: JSX.Element;
  /** A secondary click opens nothing. */
  disabled?: boolean;
  /** Open (controlled), for a menu the app opens itself (a key, the focused row). */
  open?: boolean | null;
  /** The area a secondary click (a long press, Shift+F10, the Menu key) opens it over. */
  children?: JSX.Element;
  /** It asks to open or close: the secondary click, a chosen row, Escape or a press outside. */
  onOpenChange?: (event: { open: boolean }) => void;
  testID?: string;
  class?: string;
}

/** A context menu over its area. */
export function ContextMenu(props: ContextMenuProps) {
  const shown = signal(false);
  const isOpen = () => props.open ?? shown();
  const setOpen = (open: boolean) => {
    shown.set(open);
    props.onOpenChange?.({ open });
  };
  trackOverlay(isOpen, () => setOpen(false));
  return (
    <BaseContextMenu
      testID={props.testID}
      open={isOpen()}
      disabled={!!props.disabled}
      offset={scaled(2)}
      margin={scaled(8)}
      popupClass={menuPopupClass()}
      popupStyle={menuPopupStyle()}
      popupStartingClass={MENU_HIDDEN}
      popupEndingClass={MENU_HIDDEN}
      backdropClass={SCRIM}
      onOpenChange={(e) => setOpen(e.open)}
      trigger={<View class={props.class ?? "w-full"}>{props.children}</View>}
    >
      <If when={menuIsSheet()} else={<View>{props.menu}</View>}>
        <SheetCard>
          <SheetHead />
          {props.menu}
        </SheetCard>
      </If>
    </BaseContextMenu>
  );
}

// ---- Rows ----------------------------------------------------------------------

export interface MenuItemProps {
  /** The row's text. */
  label: string;
  /** A glyph before the label, by its Lucide name (`"copy"`). */
  icon?: IconName | null;
  /** A glyph before the label from ui's own set (`Icon`'s names), in place of `icon`. */
  glyph?: IconKey | null;
  /** The color of the kind the glyph names (a mailbox), drawn in Apple's look only. */
  hue?: Hue | null;
  /** A shortcut at the row's end, as the keymap writes it: `"mod-s"` reads `cmd-s` on macOS. */
  shortcut?: string | null;
  /** A checkable row: an accent check at its end while `true`. Left out, the row is not checkable. */
  checked?: boolean | null;
  /** Text at the row's end before any check: a count. */
  trailing?: string | null;
  /** Destructive: danger text. */
  danger?: boolean;
  /** Not choosable; dimmed. */
  disabled?: boolean;
  /** Choosing it closes the menu (`true` when left out; a checkable row stays open). */
  closeOnSelect?: boolean | null;
  /** It was chosen (a press, Return or Space). */
  onSelect?: () => void;
  testID?: string;
  class?: string;
}

/** `"chevron-down"` → Lucide's `ChevronDown`; nothing for a name the set lacks. */
export function lucide(name: string): string | undefined {
  const key = name.replace(/(^|-)([a-z0-9])/g, (_m, _d, c: string) => c.toUpperCase());
  const svg = (L as unknown as Record<string, unknown>)[key];
  return typeof svg === "string" ? svg : undefined;
}

/** A menu row. */
export function MenuItem(props: MenuItemProps) {
  const checkable = () => props.checked !== undefined && props.checked !== null;
  const svg = () => (props.glyph ? icons[props.glyph] : props.icon ? lucide(props.icon) : undefined);
  const hue = () => (appleLook() && !props.disabled ? props.hue : null);
  const tone = () => (props.danger && !props.disabled ? "text-danger" : "text-foreground");
  return (
    <BaseMenuItem
      testID={props.testID}
      disabled={!!props.disabled}
      checked={checkable() ? !!props.checked : null}
      closeOnSelect={props.closeOnSelect ?? !checkable()}
      accessibilityLabel={props.label}
      onSelect={() => props.onSelect?.()}
      class={cx(
        "group flex-row items-center",
        menuIsSheet() ? cx("gap-3 px-3", sizedBox("h-11", "h", 44)) : cx("gap-2 px-2", sizedBox("h-[30px]", "h", 30)),
        RADIUS,
        tone(),
        "transition-colors duration-[120ms] motion-reduce:transition-none",
        FILL.cursor,
        FILL.pressed,
        "disabled:bg-transparent disabled:text-text-secondary disabled:opacity-60",
        props.class ?? "",
      )}
    >
      <If when={svg()}>
        <View class={hue() ? HUE_TEXT[hue()!] : menuIsSheet() && !props.danger ? "text-text-secondary" : ""}>
          <NshIcon icon={hue() ? washedGlyph(svg()!) : svg()!} size={scaled(menuIsSheet() ? 18 : 14)} />
        </View>
      </If>
      <Text class={cx(menuIsSheet() ? TYPE.body : TYPE.md, "flex-1 line-clamp-1")}>{props.label}</Text>
      <If when={props.trailing}>
        <Text class={cx(menuIsSheet() ? TYPE.body : TYPE.md, "pl-3 text-text-secondary")}>{props.trailing}</Text>
      </If>
      <If when={props.shortcut && !menuIsSheet()}>
        <Text class={cx(TYPE.sm, TEXT.mono, "pl-4 text-text-secondary")} accessibilityLabel={keyCapLabel(props.shortcut!)}>
          {keyCapParts(props.shortcut!).join(" ")}
        </Text>
      </If>
      <If when={checkable()}>
        <View class={cx("pl-4 items-center text-primary", props.checked ? "opacity-100" : "opacity-0")}>
          <NshIcon icon={L.Check} size={scaled(menuIsSheet() ? 16 : 12)} />
        </View>
      </If>
    </BaseMenuItem>
  );
}

export interface MenuSubmenuProps {
  /** The trigger row's text, and the sheet's back row's. */
  label: string;
  /** A glyph before the label, from ui's own set. */
  glyph?: IconKey | null;
  /** Text at the trigger row's end, before its chevron: what is chosen inside. */
  trailing?: string | null;
  /** Its rows: `MenuItem`, `MenuSeparator`, `MenuLabel`. */
  children?: JSX.Element;
  testID?: string;
}

/**
 * A row that opens more rows: beside it in a popup, in place of the rows
 * around it in a sheet, with a back row first (Escape and back return too).
 * A sheet keeps a long group (a mailbox's labels) one row tall this way.
 */
export function MenuSubmenu(props: MenuSubmenuProps) {
  const sheet = () => menuIsSheet();
  const row = () =>
    cx(
      "group flex-row items-center text-foreground",
      sheet() ? cx("gap-3 px-3", sizedBox("h-11", "h", 44)) : cx("gap-2 px-2", sizedBox("h-[30px]", "h", 30)),
      RADIUS,
      "transition-colors duration-[120ms] motion-reduce:transition-none",
      FILL.cursor,
      FILL.pressed,
    );
  const size = () => scaled(sheet() ? 18 : 14);
  return (
    <BaseSubmenu
      offset={scaled(4)}
      trigger={
        <View testID={props.testID} class={row()} accessibilityLabel={props.trailing ? props.label + ", " + props.trailing : props.label}>
          <If when={props.glyph && icons[props.glyph]}>
            <View class={sheet() ? "text-text-secondary" : ""}>
              <NshIcon icon={icons[props.glyph!]} size={size()} />
            </View>
          </If>
          <Text class={cx(sheet() ? TYPE.body : TYPE.md, "flex-1 line-clamp-1")}>{props.label}</Text>
          <If when={props.trailing}>
            <Text class={cx(sheet() ? TYPE.body : TYPE.md, "pl-3 text-text-secondary line-clamp-1 shrink")}>{props.trailing}</Text>
          </If>
          <View class="pl-2 text-text-secondary">
            <NshIcon icon={L.ChevronRight} size={scaled(sheet() ? 16 : 12)} />
          </View>
        </View>
      }
      back={
        <View testID={props.testID ? props.testID + "-back" : undefined} class={cx(row(), "text-primary")} accessibilityLabel={"Back from " + props.label}>
          <NshIcon icon={L.ChevronLeft} size={size()} />
          <Text class={cx(sheet() ? TYPE.body : TYPE.md, "flex-1 font-semibold line-clamp-1")}>{props.label}</Text>
        </View>
      }
    >
      {props.children}
    </BaseSubmenu>
  );
}

/** A 1pt divider between groups of rows, 4pt above and below. */
export function MenuSeparator(props: { testID?: string; class?: string }) {
  return <BaseMenuSeparator testID={props.testID} class={cx("h-px bg-border", menuIsSheet() ? "my-1.5 mx-3" : "my-1", props.class ?? "")} />;
}

/**
 * One key cap: mono caption on `surface-raised`, one border, 20 tall, at
 * least 20 wide. (The ui `Kbd` draws the same; this one serves
 * tooltips; menu rows write their shortcut as muted text instead.)
 */
export function MenuKey(props: { label: string }) {
  return (
    <View class={cx("h-5 min-w-5 px-1.25 items-center justify-center bg-surface-raised", RADIUS, LINE.border)}>
      <Text class={cx(TYPE.sm, TEXT.mono, "text-foreground")}>{props.label}</Text>
    </View>
  );
}

/** A chord as key caps, as the platform writes it (`"mod-s"` → `cmd` `s` on macOS). */
export function KeyCaps(props: { shortcut: string }) {
  const keys = () => keyCapParts(props.shortcut);
  return (
    <View class="flex-row items-center gap-1" accessibilityLabel={keyCapLabel(props.shortcut)}>
      <Each of={keys()} key="index">
        {(key) => <MenuKey label={key()} />}
      </Each>
    </View>
  );
}

/** A group's heading inside a menu: not focusable, not choosable. */
export function MenuLabel(props: { label: string; testID?: string; class?: string }) {
  return (
    <Text
      testID={props.testID}
      role="header"
      class={cx(TEXT.section, menuIsSheet() ? "px-3 pt-3 pb-1.5" : "px-2 pt-2 pb-1", props.class ?? "")}
    >
      {props.label}
    </Text>
  );
}
