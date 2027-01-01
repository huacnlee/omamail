// The window: header, body (navigation, collection, content), status bar and
// the overlay layer, in the regions docs/DESIGN.md fixes. Owner: the shell
// agent. Features are slotted in by their exported components; the shell
// decides only where each sits and when it shows. On a phone (compact mode
// where `platform.desktop` is false) the header and the status line give way
// to a navigation bar and a toolbar (MobileNav.tsx).
import { AnimatedValue, Animated, cleanup, Easing, effect, platform, reduceMotion, signal, untracked, verticalSizeClass, View, windowSize, type KeyEvent } from "nsh";
import { currentWindow } from "nsh/desktop";
import { loadAccounts } from "../app/bootstrap";
import { rememberMailboxChoice } from "../features/mailbox/remember";
import { persistPrefs, prefs } from "../app/prefs";
import { app } from "../app/store";
import { endTyping } from "../app/typing";
import { AccountSetup, startAccounts } from "../features/accounts";
import { AssistantDock } from "../features/assistant";
import { CalendarService, CalendarView } from "../features/calendar";
import { ComposeSurface, openCompose } from "../features/compose";
import { MessageList } from "../features/list";
import { MailboxDialogs, MailboxSidebar, MailboxTabs, mailboxStore } from "../features/mailbox";
import { Reader } from "../features/reader";
import { SettingsPage, settings } from "../features/settings";
import { keyReport, registerCommand } from "../keys/commands";
import { keyContext, mouseBack, useKeyRouter } from "../keys/router";
import { isApple } from "../keys/labels";
import { ACTION_BAR_HEIGHT, appleLook, ConfirmHost, cx, DURATION, FILL, SplitPane, SplitPanel, Toaster, toolbarFloats, touchUI, uiScale } from "../ui";
import { Header } from "./Header";
import { EdgeSwipeBack, MobileNavBar, MobileToolbar } from "./MobileNav";
import { migrateLegacyMailClient, startLaunchLinks } from "./launch";
import { bodyFor, LIST, listWidthFor, modeFor, SIDEBAR, sidebarVisible, sidebarWidthFor, type BodyState } from "./layout";
import { useMenuBar } from "./menuBar";
import { ShortcutHelp } from "./ShortcutHelp";
import { hidesOnClose } from "./windowFocus";
import { STATUS_BAR_HEIGHT, StatusBar } from "./StatusBar";
import { checkForUpdatesQuietly } from "./updates";

export interface ShellProps {
  /** The window is the app's own, so the menu offers Quit. */
  canQuit?: boolean;
  onQuit?: () => void;
  /** Read the launch's and later launches' mailto: links (default true).
   * Fixtures turn it off: this process's arguments are not theirs. */
  launchLinks?: boolean;
  /** Look for a newer release once at launch (default true). */
  updates?: boolean;
}

export function Shell(props: ShellProps) {
  persistPrefs();
  useKeyRouter();
  useMenuBar();
  rememberMailboxChoice();
  void loadAccounts();
  // Stored settings (appearance, undo window, list paging) apply from the
  // start, not from the first visit to Settings; both calls are idempotent.
  void settings.load();
  startAccounts();
  // A second launch with a mailto: link (Linux, Windows) opens a draft here.
  if (props.launchLinks !== false) {
    const stopLinks = startLaunchLinks((request) => openCompose(request));
    cleanup(stopLinks);
    // A Qt-era plugin user's SUPER+SHIFT+E and mailto: default still point
    // at the old plugin; this app takes them over once (Linux only).
    migrateLegacyMailClient();
  }
  if (props.updates !== false) checkForUpdatesQuietly();

  // Native split panels allocate their children outside LayoutAnimation.
  // Drive their actual width, starting a reversal at the last painted size.
  const movingWidth = signal<number | null>(null);
  const expandedWidth = () => sidebarWidthFor(prefs.sidebarWidth(), false, uiScale());
  const railWidth = () => SIDEBAR.rail * uiScale();
  const targetWidth = () => app.sidebarCollapsed() ? railWidth() : expandedWidth();
  const reveal = () => {
    const width = movingWidth();
    if (width === null) return undefined;
    return Math.max(0, Math.min(1, (width - railWidth()) / (expandedWidth() - railWidth())));
  };
  let frame: number | undefined;
  cleanup(() => cancelAnimationFrame(frame));
  registerCommand("toggleSidebar", () => {
    cancelAnimationFrame(frame);
    const from = movingWidth() ?? targetWidth();
    movingWidth.set(reduceMotion() ? null : from);
    app.toggleSidebar();
    if (movingWidth() === null) return;
    const start = performance.now();
    const tick = () => {
      const t = (performance.now() - start) / 200;
      if (t >= 1 || reduceMotion()) return movingWidth.set(null);
      movingWidth.set(from + (targetWidth() - from) * (1 - (1 - t) ** 5));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  });

  // A phone keeps its one column on its side too (compact height: UIKit's
  // trait on iOS, so an iPad is never one): three panes at a landscape
  // phone's width leave none of them room to read.
  const mode = () =>
    modeFor(windowSize().width, keyReport().assistantWidth ?? 0, uiScale(), touchUI() && verticalSizeClass() === "compact");
  const state = (): BodyState => ({
    mode: mode(),
    showPage: app.showPage(),
    composing: app.composing(),
    calendarVisible: app.calendarVisible(),
    readerOpen: app.readerOpen(),
  });
  const body = () => bodyFor(state());
  const compact = () => mode() === "compact";
  // The open message's or the draft's buttons, along the bottom above the status line.
  const bottomActions = () => body() === "compose" || body() === "reader" || (body() === "split" && app.selectedId() !== "");
  // A phone: one column and touch. A tablet or a desktop window this narrow
  // keeps the desktop's chrome; a Linux phone opts in (ui/touch.ts).
  const phone = () => touchUI() && compact();
  // Its navigation bar, which names a page and holds its Back. A draft hides
  // it, also while a page opened over the draft is what shows.
  const phoneBar = () => phone() && !app.composing();

  // The list, the open message and Settings run to the screen's bottom edge under the floating toolbar.
  const underToolbar = () => phone() && toolbarFloats() && (body() === "list" || body() === "reader" || (body() === "page" && app.navPage().kind === "settings"));

  // The phone's screens slide as a navigation stack does: a pushed screen
  // (the reader, Settings) comes in from the trailing edge, and going back
  // brings the screen underneath in from the leading side. The edge swipe
  // moves the same value with the finger.
  const slide = new AnimatedValue(0);
  const depthOf = (b: string) => (b === "page" ? 2 : b === "reader" ? 1 : 0);
  let shownDepth = untracked(() => depthOf(body()));
  effect(() => {
    const depth = depthOf(body());
    const onPhone = phone();
    untracked(() => {
      const from = shownDepth;
      shownDepth = depth;
      if (!onPhone || depth === from || reduceMotion()) return;
      const width = windowSize().width;
      slide.set(depth > from ? width : -width * 0.3);
      Animated.timing(slide, { toValue: 0, duration: DURATION.slow, easing: Easing.out(Easing.cubic) }).start();
    });
  });
  const pushed = () => phone() && (body() === "reader" || (body() === "page" && app.nav().length > 1));

  // Back on a root closes the window, as the Qt client's requestClose did;
  // on macOS it hides it, as the close button does (the app stays in the Dock).
  const window = currentWindow();
  effect(() => {
    if (app.closeRequests() > 0) untracked(() => (hidesOnClose() ? window.hide() : window.close()));
  });

  // Holding the mailbox digits' modifier (Ctrl; Command on Apple platforms,
  // where the table's Ctrl is bound as Command) names every rail row. A
  // modifier alone binds nothing, so it is read off the raw key events and
  // accepts nothing. Losing the window's focus clears it: the release can
  // land in another window, and the numbers would stay painted on.
  const held = signal(false);
  const heldKey = () => (isApple() ? "Meta" : "Control");
  const onKey = (e: KeyEvent, down: boolean) => {
    if (e.key === heldKey()) held.set(down);
    else if (down && !(isApple() ? e.modifiers.platform : e.modifiers.control)) held.set(false);
  };
  window.on("focusChange", (e) => {
    if (!e.focused) held.set(false);
  });
  effect(() => {
    const context = keyContext();
    const show = held() && (context === "list" || context === "reader");
    untracked(() => mailboxStore.setSlotHintsVisible(show));
  });

  return (
    <View
      class={cx("flex-1 bg-background", touchUI() && SAFE_AREA, touchUI() && !underToolbar() && SAFE_BOTTOM)}
      onKeyDown={(e) => onKey(e, true)}
      onKeyUp={(e) => onKey(e, false)}
      onMouseUp={(e) => {
        // The mouse's back button carries Escape's intent (MouseBack.qml).
        if (e.button === "back") mouseBack();
      }}
    >
      <If when={!app.composing()}>
        <If when={phone()} else={<Header mode={mode()} canQuit={props.canQuit === true} onQuit={() => props.onQuit?.()} />}>
          <MobileNavBar body={body()} canQuit={props.canQuit === true} onQuit={() => props.onQuit?.()} />
        </If>
      </If>
      <View class="flex-1 flex-row">
        <View class="flex-1" style={phone() ? { transform: [{ translateX: slide }] } : undefined} onTouchStartCapture={touchUI() ? undefined : endTyping}>
          <If when={body() === "page"}>
            <If when={app.navPage().kind === "settings"} else={<AccountSetup titled={phoneBar()} />}>
              <SettingsPage titled={phoneBar()} />
            </If>
          </If>
          <If when={body() === "compose"}>
            <ComposeSurface />
          </If>
          <If when={body() !== "page" && body() !== "compose"}>
            <SplitPane
              label="Sidebar width"
              disabled={movingWidth() !== null}
              onResize={(sizes) => {
                if (sidebarVisible(state()) && !app.sidebarCollapsed() && sizes.length > 1) prefs.setSidebarWidth(sizes[0]);
              }}
              onReset={() => prefs.setSidebarWidth(0)}
            >
              <SplitPanel
                testID="sidebar-pane"
                visible={sidebarVisible(state())}
                fixed
                size={movingWidth() ?? targetWidth()}
                minSize={movingWidth() ?? (app.sidebarCollapsed() ? SIDEBAR.rail : SIDEBAR.min) * uiScale()}
                maxSize={movingWidth() ?? (app.sidebarCollapsed() ? SIDEBAR.rail : SIDEBAR.max) * uiScale()}
              >
                {/* The column sits on the muted well (v2 Materials); its one
                    hairline is the split's separator, owned here. */}
                <View class={cx("flex-1", FILL.inset, movingWidth() !== null ? "overflow-hidden" : "")}>
                  {/* Clip the fully laid-out names rather than asking the text engine
                      to ellipsize them at every intermediate split width. */}
                  <MailboxSidebar
                    switcher={sidebarVisible(state())}
                    reveal={reveal()}
                    expandedWidth={expandedWidth()}
                  />
                </View>
              </SplitPanel>
              <SplitPanel testID="main-pane">
                <If when={body() === "calendar"} else={<MailPanes compact={compact()} phone={phone()} />}>
                  <CalendarView />
                </If>
              </SplitPanel>
            </SplitPane>
            <MailboxDialogs />
          </If>
          <If when={pushed()}>
            <EdgeSwipeBack slide={slide} width={windowSize().width} onBack={() => app.back()} />
          </If>
        </View>
        <View testID="assistant-slot" class="h-full">
          {/* Composing hides the header, so the dock then reaches the window's top. */}
          <AssistantDock atWindowTop={app.composing()} />
        </View>
      </View>
      <If when={phone()} else={<StatusBar mode={mode()} sidebarToggle={sidebarVisible(state())} />}>
        <MobileToolbar actions={body() === "list" || body() === "calendar"} float={underToolbar()} overBar={body() === "reader"} />
      </If>
      <ShortcutHelp />
      {/* Reminders, the event composer and delete confirm, on every page. */}
      <CalendarService />
      <Toaster bottomInset={bottomActions() ? STATUS_BAR_HEIGHT + ACTION_BAR_HEIGHT + (appleLook() ? 12 : 0) : 0} />
      {/* Where ui confirm() asks: the main window only, not compose's. */}
      <ConfirmHost />
    </View>
  );
}

/** Mobile (NSH's one definition: phones, tablets, Mac Catalyst): the
 * surface reaches under the status bar, the notch and the home indicator, so
 * the window's content keeps inside the safe area (the background still
 * fills the edges). Desktops keep the edge: the TitleBar already reserves
 * their title band, which they also report as safe area. */
const SAFE_AREA =
  "pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]";

/** The home indicator's room, except where the list scrolls under it. */
const SAFE_BOTTOM = "pb-[env(safe-area-inset-bottom)]";

/** The list and the reader: side by side with a stored split, or in compact
 * mode one at a time. On a phone the navigation bar holds Back and the
 * mailboxes sheet, so the list has no tabs and the reader no Back bar. */
function MailPanes(props: { compact: boolean; phone: boolean }) {
  const width = signal(0);
  const listShown = () => !(props.compact && app.readerOpen());
  const readerShown = () => !props.compact || app.readerOpen();
  return (
    <View class="flex-1" onLayout={(e) => width.set(e.bounds.size.width)}>
      <SplitPane
        label="Message list width"
        disabled={props.compact}
        onResize={(sizes) => {
          if (!props.compact && sizes.length > 1) prefs.setListWidth(sizes[0]);
        }}
        onReset={() => prefs.setListWidth(0)}
      >
        <SplitPanel
          testID="list-pane"
          visible={listShown()}
          size={props.compact ? null : listWidthFor(prefs.listWidth(), width(), uiScale())}
          minSize={LIST.min * uiScale()}
        >
          <View class="flex-1">
            {/* No sidebar in compact mode: the mailboxes ride above the list. */}
            <If when={props.compact && !props.phone}>
              <MailboxTabs />
            </If>
            <MessageList />
          </View>
        </SplitPanel>
        <SplitPanel testID="reader-pane" visible={readerShown()} minSize={LIST.readerMin * uiScale()}>
          <View class="flex-1">
            {/* One column: the reader's Back bar does what Escape does here,
                one step back off the reader to the list. */}
            <Reader onBack={props.compact && !props.phone ? () => app.back() : undefined} />
          </View>
        </SplitPanel>
      </SplitPane>
    </View>
  );
}
