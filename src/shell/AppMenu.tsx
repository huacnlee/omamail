// The window menu behind the header's menu button. Port of
// omarchy/ui/components/AppMenu.qml: the rows, their order and their
// conditions are the Qt menu's. Rows that open another surface end in "...".
// While it is open, j / k and Up / Down walk a cursor that starts nowhere (no
// row reads as "where you are"), and Return or o runs the row under it.
import { batch, openUrl, platform, signal, Text, View } from "nsh";
import { app } from "../app/store";
import { hasCommand, keyReport, pushKeyLayer, registerEscape, runCommand } from "../keys/commands";
import { chordLabel } from "../keys/labels";
import type { IconName } from "nsh-omarchy";
import { keyCapLabel, keyCapParts, Menu, MenuItem, MenuSeparator, NavRow, Popover, Separator, sizedBox, TEXT, ToolButton, touchUI, TYPE, type Hue, type IconKey, cx } from "../ui";
import { nextSelectable } from "./menuCursor";
import { checkForUpdates } from "./updates";

export const PROJECT_URL = "https://github.com/huacnlee/omamail";
export const AUTHOR_URL = "https://x.com/huacnlee";

async function openExternal(url: string) {
  try {
    const result = await openUrl(url);
    if (!result.opened) app.setNotice("No app opened " + url);
  } catch {
    app.setNotice("Could not open " + url);
  }
}

export interface AppMenuProps {
  /** Quit is offered where the window is the app's own (standalone). */
  canQuit: boolean;
  onQuit: () => void;
  /** The phone's navigation bar: the trigger at its larger touch size. */
  touch?: boolean;
}

interface Row {
  id: string;
  label: string;
  icon?: IconKey;
  /** The glyph's color in Apple's look. */
  hue?: Hue;
  /** The same glyph by its Lucide name, for the touch menu's rows. */
  glyph?: IconName;
  /** The key that does the same from anywhere, as the keymap writes it. */
  keys?: string;
  visible: boolean;
  enabled: boolean;
  /** A rule above it. */
  separated?: boolean;
  run: () => void;
}

export function AppMenu(props: AppMenuProps) {
  const open = signal(false);
  const cursor = signal(-1);
  const signedIn = () => app.accounts().length > 0;
  const rows = (): Row[] => [
    { id: "inbox", label: "Inbox", icon: "inbox", hue: "blue", glyph: "inbox", visible: !props.touch, enabled: true, run: () => app.openMailbox("inbox") },
    {
      id: "calendar", label: "Calendar", icon: "calendar", hue: "rose", glyph: "calendar", visible: keyReport().calendarAvailable !== false,
      enabled: true, run: () => app.openPage("calendar"),
    },
    {
      id: "markRead", label: "Mark these read", icon: "read", hue: "mint", glyph: "check", visible: true, separated: true,
      enabled: signedIn() && hasCommand("markAllRead"), run: () => runCommand("markAllRead"),
    },
    {
      id: "web", label: "Open web inbox...", icon: "browser", hue: "cyan", glyph: "external-link", visible: keyReport().canOpenWebInbox === true,
      enabled: signedIn(), run: () => runCommand("openWebInbox"),
    },
    {
      id: "switch", label: "Switch account...", icon: "people", hue: "violet", glyph: "user", keys: "Alt+A", visible: app.accounts().length > 1,
      enabled: true, run: () => runCommand("switchAccount"),
    },
    { id: "settings", label: "Settings...", icon: "settings", hue: "slate", glyph: "settings", keys: "Ctrl+,", visible: true, enabled: true, run: () => app.openPage("settings") },
    {
      id: "keyboard", label: "Keyboard...", icon: "keyboard", hue: "magenta", keys: "?", visible: !touchUI(), enabled: true, separated: true,
      run: () => app.openOverlay("shortcuts"),
    },
    { id: "github", label: "GitHub...", icon: "code", hue: "slate", glyph: "external-link", visible: true, enabled: true, run: () => void openExternal(PROJECT_URL) },
    { id: "twitter", label: "Twitter...", icon: "browser", hue: "cyan", glyph: "external-link", visible: true, enabled: true, run: () => void openExternal(AUTHOR_URL) },
    {
      id: "updates", label: "Check for Updates...", icon: "refresh", hue: "blue", visible: platform.desktop, enabled: true, separated: true,
      run: () => checkForUpdates(),
    },
    { id: "quit", label: "Quit", icon: "logout", hue: "slate", visible: props.canQuit && platform.desktop, enabled: true, separated: true, run: () => props.onQuit() },
  ];
  const setOpen = (value: boolean) =>
    batch(() => {
      open.set(value);
      cursor.set(-1);
    });
  const choose = (row: Row | undefined) => {
    if (!row || !row.visible || !row.enabled) return;
    setOpen(false);
    row.run();
  };
  if (props.touch) {
    // The phone's bar: nsh/base's menu, a sheet at the bottom of the screen
    // drawn for touch (ui Menu), with the rows a phone can use. Its own
    // focus and Escape handling stand in for the desktop menu's keys.
    return (
      <Menu
        testID="app-menu"
        open={open()}
        align="end"
        onOpenChange={(e) => setOpen(e.open)}
        title={app.account()?.email ?? null}
        trigger={<ToolButton icon="menu" iconOnly label="Menu" size="large" selected={open()} popupOpen={open()} testID="app-menu-button" />}
      >
        <Each of={touchRows(rows())} key={(row: Row) => row.id}>
          {(row: () => Row) => (
            <>
              <If when={row().separated}>
                <MenuSeparator />
              </If>
              <MenuItem
                testID={"app-menu-" + row().id}
                label={row().label}
                icon={row().glyph ?? null}
                hue={row().hue}
                disabled={!row().enabled}
                onSelect={() => choose(row())}
              />
            </>
          )}
        </Each>
      </Menu>
    );
  }
  return (
    <Popover
      testID="app-menu"
      open={open()}
      placement="bottom"
      // On the phone's bar the trigger is at the trailing edge: the menu lines up with it.
      align={props.touch ? "end" : "start"}
      padded={false}
      onOpenChange={(e) => setOpen(e.open)}
      trigger={<ToolButton icon="menu" iconOnly label="Menu" size={props.touch ? "large" : "small"} selected={open()} popupOpen={open()} testID="app-menu-button" />}
    >
      <If when={open()}>
        <MenuKeys
          onMove={(step) => cursor.set(nextSelectable(rows(), cursor(), step))}
          onRun={() => choose(rows()[cursor()])}
          onClose={() => setOpen(false)}
        />
        {/* At least 210 points, wider when a larger base size or a wide font
            needs it: a row's label is never cut. */}
        <View class={sizedBox("min-w-[210px]", "min-w", 210) + " p-1"} role="menu" accessibilityLabel="Menu">
          <Each of={rows()} key={(row: Row) => row.id}>
            {(row: () => Row, index: () => number) => (
              <If when={row().visible}>
                <If when={row().separated}>
                  <View class={cx("my-1")}><Separator /></View>
                </If>
                <NavRow
                  testID={"app-menu-" + row().id}
                  label={row().label}
                  icon={row().icon}
                  hue={row().hue}
                  selected={cursor() === index()}
                  dimmed={!row().enabled}
                  trailing={row().keys ? (
                    // Muted text, as the ui MenuItem writes a shortcut: no key cap.
                    <Text class={cx(TYPE.sm, TEXT.mono, "pl-4 text-text-secondary")} accessibilityLabel={keyCapLabel(chordLabel(row().keys!))}>
                      {keyCapParts(chordLabel(row().keys!)).join(" ")}
                    </Text>
                  ) : undefined}
                  onPress={() => choose(row())}
                />
              </If>
            )}
          </Each>
        </View>
      </If>
    </Popover>
  );
}

/** The visible rows; a hidden row's rule above it moves to the next visible one, so a group keeps its rule. */
export function touchRows(rows: Row[]): Row[] {
  const out: Row[] = [];
  let rule = false;
  for (const row of rows) {
    rule ||= !!row.separated;
    if (!row.visible) continue;
    out.push({ ...row, separated: rule && out.length > 0 });
    rule = false;
  }
  return out;
}

/** The menu's keys, taken from the router while it is open. */
function MenuKeys(props: { onMove: (step: number) => void; onRun: () => void; onClose: () => void }) {
  pushKeyLayer({
    j: () => props.onMove(1),
    down: () => props.onMove(1),
    k: () => props.onMove(-1),
    up: () => props.onMove(-1),
    enter: () => props.onRun(),
    o: () => props.onRun(),
  });
  registerEscape(() => {
    props.onClose();
    return true;
  });
  return null;
}
