// The phone's navigation (platform.desktop false, compact mode): a
// navigation bar at the top and a toolbar at the bottom, after iOS Mail, in
// place of the desktop's title bar and status line. The window's history is
// still the app store's stack (src/app/navigation.ts): the bar's Back, the
// edge swipe and Escape all end in the same `app.back()`.
//
//   list      [Mailboxes]   Inbox    [Search] [Menu]   / toolbar: [Check mail] status [Compose]
//   reader    [< Inbox]                                 (the reader's own action bar below)
//   settings  [< Inbox]   Settings
//   calendar  [< Inbox]    Calendar           [Menu]
//
// The mailboxes, the labels, Calendar and the account switcher are the
// desktop's sidebar, in a sheet from the leading edge. Every control is at
// least a 44pt touch target: the 44pt bars, and the ui layer's touch hit slop.
import { Animated, batch, cleanup, Easing, effect, PanResponder, reduceMotion, signal, Text, untracked, View, type AnimatedValue } from "nsh";
import { app } from "../app/store";
import { accountDetail, chosenName, labelHue, mailboxHue, mailboxStore, labelIdOfMailbox, switcherOpen, UNIFIED_LABEL } from "../features/mailbox";
import { chooseMailbox } from "../app/bootstrap";
import { listStore } from "../features/list";
import { actionName } from "../mail/listModel";
import { badgeText, type Label } from "../mail/labels";
import type { MailboxEntry } from "../mail/mailboxes";
import { hasCommand, keyReport, registerCommand, registerEscape, runCommand } from "../keys/commands";
import { Button, cx, DURATION, FILL, floatingBarRoom, GlassGroup, glassStyle, Menu, MenuItem, MenuSeparator, MenuSubmenu, scaled, sizedBox, TEXT, ToolButton, TYPE } from "../ui";
import { icons, type IconKey } from "../ui/Icon";
import { accountTitle } from "./AccountMenu";
import { AppMenu } from "./AppMenu";
import { selectionStatus } from "./StatusBar";
import { SearchBar } from "./SearchBar";
import type { Body } from "./layout";


/** The open mailbox's name for the bar's title and the reader's Back. Label
 * names are the server's: plain text. */
export function mailboxTitle(): string {
  if (app.query() !== "") return "Search";
  const labelId = labelIdOfMailbox(app.mailbox());
  if (labelId !== "") {
    const label = mailboxStore.labels().find((l) => l.id === labelId);
    const name = String(label?.name ?? label?.rawName ?? "");
    const delimiter = label?.delimiter ?? "/";
    const leaf = delimiter ? name.split(delimiter).pop() ?? name : name;
    return leaf.trim() || "Label";
  }
  const box = mailboxStore.mailboxes().find((b) => b.key === app.mailbox());
  return box?.label ?? "Inbox";
}

/** What the bar says the screen is. */
function titleFor(body: Body): string {
  if (body === "page") {
    const kind = app.navPage().kind;
    return kind === "settings" ? "Settings" : "Add a mailbox";
  }
  if (body === "calendar") return "Calendar";
  if (body === "reader") return "";
  return mailboxTitle();
}

// The mailboxes menu: the bar's leading button opens the open view's
// mailboxes and labels as ui's Menu, a sheet at the bottom of the screen on a
// phone. Choosing a row opens it; Escape, the scrim and the sheet's own
// gesture close it.
const mailboxesOpen = signal(false);

export interface MobileNavBarProps {
  body: Body;
  canQuit: boolean;
  onQuit: () => void;
}

/** The phone's navigation bar, with the search row under it while searching. */
export function MobileNavBar(props: MobileNavBarProps) {
  // The search row: opened by the bar's Search or `/` (a hardware keyboard),
  // closed by Cancel. It stays mounted while open, so a query survives a
  // visit to the reader without the field taking the keyboard again.
  const searchOpen = signal(app.query() !== "");
  let seenRequests = untracked(() => app.searchFocusRequests());
  effect(() => {
    const requests = app.searchFocusRequests();
    if (requests !== seenRequests) {
      seenRequests = requests;
      untracked(() => searchOpen.set(true));
    }
  });
  const ready = () => app.accounts().length > 0;
  // The calendar is a root beside the list, not a screen pushed over it, so
  // its Back is no history step: it switches to the mail, as the sidebar's
  // mailbox rows do on a desktop (Escape keeps the root's rule). An open
  // event draws its own Back, which this bar leaves alone.
  const calendarRoot = () => props.body === "calendar" && app.navPage().kind === "calendar";
  const canBack = () =>
    props.body === "reader" || (props.body === "page" && app.nav().length > 1) || (calendarRoot() && ready());
  const backLabel = () => (props.body === "reader" || calendarRoot() ? mailboxTitle() : "Back");
  const goBack = () => (calendarRoot() ? app.openPage("mail") : app.back());
  const roots = () => props.body === "list" || props.body === "calendar";
  const listTools = () => props.body === "list" && ready();
  // Ticking rows (a long press on one): the bar counts them and offers Done, as iOS Mail.
  const selecting = () => props.body === "list" && app.checked().length > 0;
  const searchShown = () => searchOpen() && props.body === "list";
  const cancelSearch = () =>
    batch(() => {
      if (app.query() !== "") app.search("");
      app.setSearchFocused(false);
      searchOpen.set(false);
    });
  return (
    <View testID="mobile-nav">
      <AccountSheet />
      <View
        testID="mobile-nav-bar"
        // No rule under it: its buttons float on Liquid Glass capsules, as iOS 26 draws a bar.
        class={cx(sizedBox("h-11", "h", 44), "flex-row items-center px-2")}
        role="toolbar"
        accessibilityLabel="Navigation"
      >
        {/* Leading and trailing lanes of one width, so the title sits on the screen's centre. */}
        <View class={cx("flex-row items-center", sizedBox("w-[96px]", "w", 96))}>
          <If when={canBack()}>
            <GlassGroup class="shrink min-w-0">
              <ToolButton
                testID="mobile-back"
                icon="chevronLeft"
                label={backLabel()}
                accessibilityLabel={"Back to " + (backLabel() === "Back" ? "the previous screen" : backLabel())}
                size="large"
                onPress={goBack}
              />
            </GlassGroup>
          </If>
        </View>
        <View class="flex-1 items-center min-w-0">
          {/* On the list, the title is the mailboxes menu, as iOS titles a
              view that switches what it shows ("Inbox ⌄"); it opens a sheet,
              which a sidebar glyph would not say. */}
          <If
            when={!selecting() && roots() && ready() && props.body === "list"}
            else={
              <Text testID="mobile-title" role="header" class={cx(TYPE.lg, "font-semibold text-bright line-clamp-1")}>
                {selecting() ? selectionStatus(app.checked().length) : titleFor(props.body)}
              </Text>
            }
          >
            <MailboxMenu title={titleFor(props.body)} />
          </If>
        </View>
        <View class={cx("flex-row items-center justify-end", sizedBox("w-[96px]", "w", 96))}>
          <If when={selecting()}>
            <GlassGroup>
              <ToolButton testID="mobile-selection-done" label="Done" size="large" onPress={() => listStore.clearChecks()} />
            </GlassGroup>
          </If>
          <GlassGroup class={selecting() || !(listTools() || roots() || !ready()) ? "hidden" : ""}>
          <If when={listTools()}>
            <ToolButton
              testID="mobile-search"
              icon="search"
              iconOnly
              label="Search mail"
              size="large"
              selected={searchShown()}
              onPress={() => {
                if (searchShown()) cancelSearch();
                else app.focusSearch();
              }}
            />
          </If>
          <If when={roots() || !ready()}>
            <AppMenu canQuit={props.canQuit} onQuit={props.onQuit} touch />
          </If>
          </GlassGroup>
        </View>
      </View>
      <If when={searchOpen()}>
        <View
          testID="mobile-search-row"
          // iOS's search bar: the filled field and a plain Cancel, no rule under it.
          class={cx("flex-row items-center gap-2 px-3 pb-2", searchShown() ? "" : "hidden")}
        >
          <View class="flex-1 min-w-0">
            <SearchBar phone />
          </View>
          <View class="shrink-0">
            <ToolButton testID="mobile-search-cancel" label="Cancel" size="large" onPress={cancelSearch} />
          </View>
        </View>
      </If>
    </View>
  );
}

/**
 * Switch account... on a phone: the desktop's switcher is a popover on the
 * sidebar's foot, which a phone does not show, so the accounts come up as a
 * bottom sheet instead: the combined view, each mailbox (the one in use
 * checked), then adding and managing them. It answers the same command
 * (the app menu's row, Alt+A on a hardware keyboard).
 */
function AccountSheet() {
  registerCommand("switchAccount", () => switcherOpen.set(true));
  const choose = (id: string) =>
    batch(() => {
      switcherOpen.set(false);
      chooseMailbox(id);
    });
  const open = (page: "setup" | "settings") =>
    batch(() => {
      switcherOpen.set(false);
      app.openPage(page);
    });
  return (
    <Menu testID="mobile-accounts-menu" title="Mailboxes" open={switcherOpen()} onOpenChange={(e) => switcherOpen.set(e.open)}>
      <If when={app.accounts().length > 1}>
        <MenuItem
          testID="account-row-unified"
          label={UNIFIED_LABEL}
          glyph="inbox"
          checked={app.unified()}
          closeOnSelect
          onSelect={() => choose("")}
        />
      </If>
      <Each of={app.accounts()} key={(a) => a.id}>
        {(account) => (
          <MenuItem
            testID={"account-row-" + account().id}
            label={chosenName(account()) || account().email || "New account"}
            glyph="mail"
            trailing={accountDetail(account()).text !== account().email ? accountDetail(account()).text || null : null}
            checked={!app.unified() && app.accountId() === account().id}
            closeOnSelect
            onSelect={() => choose(account().id)}
          />
        )}
      </Each>
      <MenuSeparator />
      <MenuItem testID="account-switcher-add" label="Add a mailbox..." glyph="addAccount" onSelect={() => open("setup")} />
      <MenuItem testID="account-switcher-manage" label="Manage accounts..." glyph="settings" onSelect={() => open("settings")} />
    </Menu>
  );
}

/** The open view's mailboxes, Calendar, and its labels behind one row, as a
 * menu; the place the window shows is checked. The labels are a submenu so
 * the sheet stays short however many the account has. */
function MailboxMenu(props: { title: string }) {
  const unread = () => {
    if (app.unified()) return app.accounts().reduce((n, a) => n + mailboxStore.inboxUnread(a.id), 0);
    return app.account() ? mailboxStore.inboxUnread(app.account()!.id) : 0;
  };
  const currentLabel = () => labelIdOfMailbox(app.mailbox());
  const atMailbox = (key: string) =>
    currentLabel() === "" && app.query() === "" && app.mailbox() === key && !app.calendarVisible();
  const labelName = (label: Label) => label.name || label.rawName || label.id;
  const chosenLabel = () => {
    const id = currentLabel();
    const label = id === "" ? undefined : mailboxStore.visibleLabels().find((l) => l.id === id);
    return label ? labelName(label) : null;
  };
  return (
    <Menu
      testID="mobile-mailboxes-menu"
      open={mailboxesOpen()}
      onOpenChange={(e) => mailboxesOpen.set(e.open)}
      title={app.unified() ? "All accounts" : (app.account()?.email ?? null)}
      trigger={
        // The button is the trigger itself (nsh/base presses it); screen
        // readers hear the title and that it opens a menu.
        <ToolButton
          testID="mobile-mailboxes"
          label={props.title}
          trailingIcon="chevronDown"
          strong
          size="large"
          hideTooltip
          selected={mailboxesOpen()}
          popupOpen={mailboxesOpen()}
        />
      }
    >
      <Each of={mailboxStore.mailboxes()} key={(box: MailboxEntry) => box.key}>
        {(box: () => MailboxEntry) => (
          <MenuItem
            testID={"mailbox-" + box().key}
            label={box().label}
            glyph={(box().icon in icons ? box().icon : "folder") as IconKey}
            hue={mailboxHue(box().key)}
            trailing={box().key === "unread" && unread() > 0 ? badgeText(unread()) : null}
            checked={atMailbox(box().key)}
            closeOnSelect
            onSelect={() =>
              batch(() => {
                app.search("");
                app.openMailbox(box().key);
              })
            }
          />
        )}
      </Each>
      <If when={keyReport().calendarAvailable !== false || mailboxStore.visibleLabels().length > 0}>
        <MenuSeparator />
      </If>
      <If when={keyReport().calendarAvailable !== false}>
        <MenuItem
          testID="mailbox-calendar"
          label="Calendar"
          glyph="calendar"
          hue="rose"
          checked={app.calendarVisible()}
          closeOnSelect
          onSelect={() => app.openPage("calendar")}
        />
      </If>
      <If when={mailboxStore.visibleLabels().length > 0}>
        <MenuSubmenu testID="mailbox-labels" label="Labels" glyph="label" trailing={chosenLabel()}>
          <Each of={mailboxStore.visibleLabels()} key={(label: Label) => label.id}>
            {(label: () => Label) => (
              <MenuItem
                testID={"label-" + label().id}
                label={labelName(label())}
                glyph="label"
                hue={labelHue(labelName(label()))}
                trailing={(label().unread ?? 0) > 0 ? badgeText(label().unread ?? 0) : null}
                checked={currentLabel() === label().id}
                closeOnSelect
                onSelect={() => mailboxStore.selectLabel(label().id)}
              />
            )}
          </Each>
        </MenuSubmenu>
      </If>
    </Menu>
  );
}

export interface MobileToolbarProps {
  /** Check mail and Compose belong here (the list and the calendar). */
  actions: boolean;
  /** It lies over the list's end, above the home indicator: only its glass takes touches. */
  float?: boolean;
  /** Floating, it stands above the open message's own bar. */
  overBar?: boolean;
}

/** The phone's bottom toolbar: Check mail, what the window has to say, and
 * Compose. Where it has no actions (the reader, a page) it shows only while
 * there is a notice. */
export function MobileToolbar(props: MobileToolbarProps) {
  const report = () => keyReport();
  const ready = () => app.accounts().length > 0;
  const loading = () => report().listLoading === true;
  const notice = () => (app.notice() !== "" ? app.notice() : report().lastError ?? "");
  const isError = () => app.notice() === "" && (report().lastError ?? "") !== "";
  const selecting = () => app.checked().length > 0 && !app.showPage() && !app.composing();
  const status = () => {
    if (notice() !== "") return isError() ? "Error: " + notice() : notice();
    if (selecting()) return selectionStatus(app.checked().length);
    if ((report().activity ?? "") !== "") return report().activity ?? "";
    return ready() ? (app.unified() ? UNIFIED_LABEL : accountTitle()) : "";
  };
  const shown = () => props.actions || notice() !== "";
  return (
    <If when={shown()}>
      <View class={props.float ? cx("absolute left-0 right-0 bottom-0 pointer-events-box-none", props.overBar ? floatingBarRoom() : "pb-[env(safe-area-inset-bottom)]") : ""}>
      <If when={props.actions && selecting()}>
        <SelectionToolbar />
      </If>
      <View
        testID="mobile-toolbar"
        // No rule over it: Check mail and Compose float on Liquid Glass, as iOS 26 draws a toolbar.
        class={cx(sizedBox("h-11", "h", 44), "flex-row items-center gap-2 px-2 pointer-events-box-none", props.actions && selecting() ? "hidden" : "")}
      >
        <View class={cx(sizedBox("w-[48px]", "w", 48), "flex-row")}>
          <If when={props.actions}>
            <GlassGroup>
            <ToolButton
              testID="mobile-refresh"
              icon="refresh"
              iconOnly
              label={loading() ? "Checking for mail" : "Check mail"}
              loading={loading()}
              disabled={!ready() || loading() || !hasCommand("refresh")}
              size="large"
              onPress={() => runCommand("refresh")}
            />
            </GlassGroup>
          </If>
        </View>
        <View class="flex-1 min-w-0 flex-row items-center justify-center pointer-events-box-none">
          <View
            class={cx("flex-row items-center gap-2 shrink min-w-0", props.float && status() !== "" ? "px-4 py-2" : "")}
            style={props.float && status() !== "" ? glassStyle("full", "bar") : undefined}
          >
          <Text
            testID="mobile-status"
            class={cx(isError() ? TYPE.sm + " " + TEXT.danger : TEXT.caption, "line-clamp-1 text-center shrink")}
            accessibilityLiveRegion="polite"
          >
            {status()}
          </Text>
          <If when={isError() && hasCommand("diagnoseError")}>
            <Button label="Diagnose..." size="small" variant="ghost" onPress={() => runCommand("diagnoseError")} />
          </If>
          </View>
        </View>
        <View class={cx(sizedBox("w-[48px]", "w", 48), "flex-row justify-end")}>
          <If when={props.actions}>
            <GlassGroup>
            <ToolButton
              testID="mobile-compose"
              icon="compose"
              iconOnly
              label="Compose"
              disabled={!ready()}
              size="large"
              onPress={() => {
                if (!runCommand("compose")) app.openOverlay("compose");
              }}
            />
            </GlassGroup>
          </If>
        </View>
      </View>
      </View>
    </If>
  );
}

/** The bottom toolbar while rows are ticked: the selection's actions as
 * 44pt glass buttons, replacing Check mail and Compose (iOS Mail's edit
 * toolbar). Each is also a key and in each row's swipe or menu. */
function SelectionToolbar() {
  const tool = (testID: string, icon: IconKey, label: string, run: () => void) => (
    <ToolButton testID={testID} icon={icon} iconOnly label={label} size="large" onPress={run} />
  );
  return (
    <View
      testID="mobile-selection-toolbar"
      role="toolbar"
      accessibilityLabel="Actions on the selection"
      class={cx(sizedBox("h-11", "h", 44), "flex-row items-center justify-center px-2 pointer-events-box-none")}
    >
      <GlassGroup>
        {tool("mobile-selection-archive", "archive", actionName(listStore.keyAction("archive")) || "Archive", () => listStore.actSlot("archive"))}
        {tool("mobile-selection-trash", "trash", actionName(listStore.keyAction("trash")) || "Trash", () => listStore.actSlot("trash"))}
        {tool("mobile-selection-read", "read", "Mark read", () => listStore.act("markRead"))}
        {tool("mobile-selection-unread", "unread", "Mark unread", () => listStore.act("markUnread"))}
        {tool("mobile-selection-star", "star", listStore.keyAction("star") === "unstar" ? "Unstar" : "Star", () => listStore.actSlot("star"))}
      </GlassGroup>
    </View>
  );
}

/** A strip along the screen's leading edge over a pushed screen (the reader,
 * Settings): a swipe from it toward the trailing side goes back, as iOS's
 * edge swipe does. The screen follows the finger 1:1 (`slide`); let go past
 * a third of the width, or thrown, it goes back, else it springs home. The
 * bar's Back and Escape stay the visible and keyboard ways. */
export function EdgeSwipeBack(props: { slide: AnimatedValue; width: number; onBack: () => void }) {
  const settle = () => {
    if (reduceMotion()) props.slide.set(0);
    else Animated.timing(props.slide, { toValue: 0, duration: DURATION.normal, easing: Easing.out(Easing.cubic) }).start();
  };
  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_e, g) => g.dx > 4 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderMove: (_e, g) => props.slide.set(Math.max(0, g.dx)),
    onPanResponderRelease: (_e, g) => {
      if (g.dx > props.width / 3 || (g.dx > 24 && g.vx > 500)) {
        props.slide.set(0);
        props.onBack();
      } else settle();
    },
    onPanResponderTerminate: () => settle(),
  });
  return (
    <View
      testID="edge-swipe-back"
      class="absolute left-0 top-0 bottom-0"
      style={{ width: EDGE }}
      accessibilityElementsHidden
      {...pan.panHandlers}
    />
  );
}

/** The leading strip an edge swipe starts in, in points. */
const EDGE = 20;
