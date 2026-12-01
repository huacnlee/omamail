// The status line (Visual language v2, after NsVim's): 28 tall on the muted
// well. At the left the sidebar's toggle, the ticked count and what is in
// flight; on the right either a notice or the keys useful from here as key
// caps. Port
// of App.qml's `statusBar`. A notice replaces the hints, because it is what
// the window most needs to say.
import { signal, Text, View } from "nsh";
import { app } from "../app/store";
import { hasCommand, keyReport, runCommand } from "../keys/commands";
import * as Keys from "../keys/keymap";
import { keyCaps } from "../keys/labels";
import { keyContext } from "../keys/router";
import { Button, cx, FILL, Kbd, LINE, sizedBox, StatusButton, TEXT, TYPE } from "../ui";
import { AccountMenu } from "./AccountMenu";
import { releaseSearchFocus } from "./SearchBar";
import type { Mode } from "./layout";

/** "3 selected", as the Qt bar said it. */
export function selectionStatus(count: number): string {
  return count === 1 ? "1 selected" : count + " selected";
}

export interface StatusBarProps {
  mode: Mode;
  /** The sidebar can be shown or hidden here (it has a pane in this layout). */
  sidebarToggle: boolean;
}

export function StatusBar(props: StatusBarProps) {
  const hintsWidth = signal(0);
  const barWidth = signal(0);
  const leftWidth = signal(0);
  const report = () => keyReport();
  const notice = () => {
    if (app.notice() !== "") return app.notice();
    return report().lastError ?? "";
  };
  const isError = () => app.notice() === "" && (report().lastError ?? "") !== "";
  const hints = () => Keys.hintsFor(keyContext(), report().unavailable ?? [], app.cursorId() !== "", report().actions ?? null)
    .map((h) => ({ caps: keyCaps(h.key), label: h.label }));
  // Hints are a nicety and the address a fact: they step off whole rather
  // than arrive cut in half.
  const hintsFit = () => barWidth() - leftWidth() - 24 >= hintsWidth();
  const selecting = () => app.checked().length > 0 && !app.showPage() && !app.composing();
  return (
    <View
      testID="status-bar"
      class={cx(sizedBox("h-7", "h", 28), "flex-row items-center gap-2 border-t pr-3", LINE.divider, FILL.inset)}
      onLayout={(e) => barWidth.set(e.bounds.size.width)}
      // As Shell's body: a press here hands the keyboard back from the search field.
      onTouchStartCapture={() => releaseSearchFocus()}
    >
      {/* The sidebar's toggle at the window's corner (its one home), then
          what is ticked and what is in flight. The address is the sidebar's
          footer, so the line names it only where no sidebar shows. */}
      <View
        // The toggle's glyph on the sidebar icons' line (12 in); without a
        // sidebar, the address's text 12 in, as the hints are at the right.
        class={cx("flex-row items-center gap-2 shrink", props.sidebarToggle ? sizedBox("pl-[9px]", "pl", 9) : sizedBox("pl-[6px]", "pl", 6))} onLayout={(e) => leftWidth.set(e.bounds.size.width)}>
        <If when={props.sidebarToggle}>
          <StatusButton
            testID="status-sidebar-toggle"
            icon="sidebar"
            // The label says which way it goes; the sidebar shows whether it is out.
            label={app.sidebarCollapsed() ? "Show the sidebar" : "Hide the sidebar"}
            shortcut="["
            onPress={() => {
              if (!runCommand("toggleSidebar")) app.toggleSidebar();
            }}
          />
        </If>
        {/* No sidebar here to name the mailbox: the line does. */}
        <If when={!props.sidebarToggle}>
          <AccountMenu />
        </If>
        <If when={selecting()}>
          <Text testID="status-selection" class={cx(TEXT.captionStrong, "font-semibold")}>
            {selectionStatus(app.checked().length)}
          </Text>
        </If>
        <If when={(report().activity ?? "") !== "" && !app.showPage()}>
          <Text testID="status-activity" class={cx(TEXT.caption, sizedBox("max-w-[360px]", "max-w", 360), "line-clamp-1")}>
            {report().activity ?? ""}
          </Text>
        </If>
      </View>
      <View class="flex-1" />
      <If when={notice() !== ""}>
        <View class={cx("flex-row items-center gap-2 shrink")}>
          <Text
            testID="status-notice"
            class={cx(isError() ? TYPE.sm + " " + TEXT.danger : TEXT.caption, "line-clamp-1")}
            accessibilityLiveRegion="polite"
          >
            {isError() ? "Error: " + notice() : notice()}
          </Text>
          <If when={isError() && hasCommand("diagnoseError")}>
            <Button label="Diagnose with AI..." size="small" variant="ghost" onPress={() => runCommand("diagnoseError")} />
          </If>
        </View>
      </If>
      <If when={notice() === "" && props.mode !== "compact"}>
        <View
          testID="status-key-hints"
          class={hintsFit() ? "opacity-100" : "opacity-0"}
          accessibilityElementsHidden={!hintsFit()}
          onLayout={(e) => hintsWidth.set(e.bounds.size.width)}
        >
          {/* One cap per key (⇧J ⇧K), not KeyHints' one cap per hint. */}
          <View class={cx("flex-row items-center gap-3")} accessibilityLabel="Keyboard shortcuts">
            <Each of={hints()} key={(h) => `${h.caps.join(" ")}\u0000${h.label}`}>
              {(hint) => (
                <View class={cx("flex-row items-center gap-1")}>
                  <Each of={hint().caps} key="index">{(cap) => <Kbd keys={cap()} size="compact" />}</Each>
                  <Text class={cx(TEXT.caption, "leading-none")}>{hint().label}</Text>
                </View>
              )}
            </Each>
          </View>
        </View>
      </If>
    </View>
  );
}
