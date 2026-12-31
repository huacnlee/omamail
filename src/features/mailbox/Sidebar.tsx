// The mailbox sidebar (MailboxSidebar.qml, docs/DESIGN.md "Sidebar"): the
// groups (the provider's mailboxes, then its labels or folders A to Z)
// scroll; the foot (Calendar, then the account and its switcher) stays
// reachable. The collapse toggle is the shell's, in the header; the first row
// lines up with the list's first row. The shell sizes the pane (184pt by
// default, the 44pt icon rail collapsed) and draws its muted surface and
// inner hairline; this view is transparent.
//
// In All mailboxes, which has no labels of its own, each account's labels
// follow under its address (or "Labels" when only one has any); a press
// opens that account, then the label.
//
// All mailboxes has no labels of its own: each account's labels follow under
// its address (or "Labels" when only one account has any), and a press opens
// that account, then the label.
//
// Collapsed rows keep their icon and active state and move their name to a
// tooltip. The open row is the selected fill, the foreground and bold, never
// color alone. Mailbox rows carry no count, as in Qt; a label's unread is a
// count and bold (a corner dot on the rail). Holding Ctrl
// shows each row's digit, from the same slots Ctrl+1 to Ctrl+9 open. Label
// and folder names are the server's: plain text everywhere.
import { batch, cleanup, effect, Scroll, untracked, View, type ViewRef } from "nsh";
import { app } from "../../app/store";
import { pushKeyLayer, registerCommand, registerEscape } from "../../keys/commands";
import * as Accounts from "../../mail/accounts";
import { labelIdOfMailbox, labelTree, slotNumberOf, type LabelRow } from "../../mail/labels";
import type { MailboxEntry } from "../../mail/mailboxes";
import { ContextMenuArea, cx, HEIGHT, Icon, NavList, NavRow, useRovingFocus, SectionHeading, Separator, sizedBox, type IconKey, icons } from "../../ui";
import { AccountFooter, AccountSwitcher, chosenName } from "./AccountSwitcher";
import { isDropMailbox, messageDrag, registerDropTarget, type DropTarget } from "./drag";
import { labelHue, mailboxHue } from "./hues";
import { LabelMenuItems, LabelMoveDialog, NamePromptDialog } from "./LabelMenu";
import { LabelPicker, MovePicker } from "./MessagePicker";
import { closeLabelPopups, closeMailboxPopups, closeMessagePickers, menuPath, switcherOpen } from "./popups";
import { mailboxStore, useMailboxSync } from "./store";

/** A provider's icon name, as a key of the app's icon set (mail when unknown). */
export function iconKey(name: string | undefined): IconKey {
  return name && name in icons ? (name as IconKey) : "mail";
}

/** The digit a row's chip shows while Ctrl is held, or "". */
function slotKey(kind: "mailbox" | "label", handle: string): string {
  if (!mailboxStore.slotHintsVisible()) return "";
  const n = slotNumberOf(mailboxStore.slots(), kind, handle);
  return n > 0 ? String(n) : "";
}

/** A row's `rowRef` that registers its bounds for a message drag while it can take drops. */
function dropRef(kind: DropTarget["kind"], key: () => string, enabled: () => boolean) {
  let off: (() => void) | null = null;
  cleanup(() => off?.());
  return (ref: ViewRef) => {
    off?.();
    off = enabled() ? registerDropTarget(kind, key(), ref) : null;
  };
}

/** The roving key of a mailbox row and of a label row. */
const mailboxRovingKey = (key: string) => `mailbox:${key}`;
const labelRovingKey = (path: string, accountId?: string) => (accountId ? `label:${accountId}\u0000${path}` : `label:${path}`);

/** The combined view's label press: opens the label's account, then the label. */
function openAccountLabel(accountId: string, labelId: string) {
  batch(() => {
    app.openAccount(accountId);
    mailboxStore.selectLabel(labelId);
  });
}

/** In the combined view, each account with labels: its label tree under its address. */
type LabelGroup = { accountId: string; title: string; rows: LabelRow[] };

function combinedLabelGroups(folds: readonly string[]): LabelGroup[] {
  return app
    .accounts()
    .map((a) => ({ accountId: a.id, title: chosenName(a) || a.email, rows: labelTree(mailboxStore.labelsOf(a.id), folds) }))
    .filter((g) => g.rows.length > 0);
}

function MailboxRow(props: { box: MailboxEntry; collapsed: boolean }) {
  const selected = () =>
    app.page() === "mail" && app.mailbox() === props.box.key && app.query() === "" && !app.calendarVisible();
  return (
      <NavRow
        testID={`mailbox-${props.box.key}`}
        rowRef={dropRef("mailbox", () => props.box.key, () => isDropMailbox(props.box.key))}
        rovingKey={mailboxRovingKey(props.box.key)}
        label={props.box.label}
        icon={iconKey(props.box.icon)}
        hue={mailboxHue(props.box.key)}
        selected={selected()}
        slotKey={slotKey("mailbox", props.box.key) || undefined}
        collapsed={props.collapsed}
        dropActive={messageDrag.isOver("mailbox", props.box.key)}
        onPress={() =>
          batch(() => {
            app.search("");
            app.openMailbox(props.box.key);
          })
        }
      />
  );
}

function LabelRowView(props: {
  row: LabelRow;
  collapsed: boolean;
  monitored: boolean;
  /** The label's account; set in the combined view, where a press opens that account first. */
  accountId?: string;
}) {
  const combined = () => !!props.accountId;
  const open = () =>
    !combined() && props.row.selectable && app.page() === "mail" && labelIdOfMailbox(app.mailbox()) === props.row.id;
  const rovingKey = () => labelRovingKey(props.row.path, props.accountId);
  const menuKey = () => rovingKey();
  let owner = props.accountId || app.accountId();
  // The fold chevron: a press target of its own (Qt: the chevron folds, the
  // row opens), but no Tab stop, since the sidebar is one stop and Left /
  // Right fold from the keyboard.
  const chevron = () => (
    <View
      testID={`fold-${props.row.path}`}
      role="button"
      accessibilityLabel={props.row.expanded ? `Fold ${props.row.name}` : `Unfold ${props.row.name}`}
      focusable={false}
      hitSlop={6}
      class="size-4 items-center justify-center"
      onPress={() => mailboxStore.toggleFolder(props.row.path)}
    >
      <Icon name="chevronDown" size={14} class={cx("text-text-secondary transition-transform duration-[200ms] ease-out motion-reduce:transition-none", props.row.expanded ? "rotate-0" : "-rotate-90")} />
    </View>
  );
  return (
    <ContextMenuArea
      onOpenChange={(isOpen) => {
        if (isOpen) owner = props.accountId || app.accountId();
        menuPath.set(isOpen ? menuKey() : "");
      }}
      menu={<LabelMenuItems accountId={owner} labelId={props.row.id} path={props.row.path} />}
    >
      {(menuOpen) => (
          <NavRow
            testID={combined() ? `label-${props.accountId}-${props.row.path}` : `label-${props.row.path}`}
            rowRef={dropRef("label", () => props.row.id, () => props.row.selectable && !combined())}
            rovingKey={rovingKey()}
            unread={!open() && props.row.unread > 0}
            label={props.row.name}
            icon={props.monitored ? "eye" : "label"}
            hue={labelHue(props.row.path)}
            tooltipText={props.row.path !== props.row.name ? props.row.path : undefined}
            selected={open() || menuOpen() || menuPath() === menuKey()}
            count={props.row.unread}
            slotKey={props.row.selectable && !combined() ? slotKey("label", props.row.id) || undefined : undefined}
            dimmed={!props.row.selectable}
            depth={props.row.depth}
            collapsed={props.collapsed}
            dropActive={props.row.selectable && !combined() && messageDrag.isOver("label", props.row.id)}
            trailing={props.row.hasChildren && !props.collapsed ? chevron() : undefined}
            onPress={() => {
              if (!props.row.selectable) mailboxStore.toggleFolder(props.row.path);
              else if (props.accountId) openAccountLabel(props.accountId, props.row.id);
              else mailboxStore.selectLabel(props.row.id);
            }}
          />
      )}
    </ContextMenuArea>
  );
}

/** Whether any mailbox here has a calendar the window can show. */
function calendarAvailable(): boolean {
  return app.accounts().some((a) => Accounts.calendarProvider({ provider: a.provider, email: a.email } as any) !== "");
}

export interface MailboxSidebarProps {
  reveal?: number;
  expandedWidth?: number;
  /** The footer opens the account switcher (default). Off while the sidebar is
   * hidden (a narrow window), where the status line's address is its anchor:
   * one switcher at a time. */
  switcher?: boolean;
}

export function MailboxSidebar(props: MailboxSidebarProps = {}) {
  useMailboxSync();
  const collapsed = () => props.reveal === undefined ? app.sidebarCollapsed() : props.reveal < 0.06;
  const rows = () => labelTree(mailboxStore.labels(), mailboxStore.collapsedFolders());
  // The combined view has no labels of its own: it lists every account's, each under its address.
  const groups = () => (app.unified() ? combinedLabelGroups(mailboxStore.collapsedFolders()) : []);
  const accountId = () => app.accountId();
  const roving = useRovingFocus({
    targets: () => [
      ...mailboxStore.mailboxes().map((b) => ({ key: mailboxRovingKey(b.key), opens: true, depth: 0, folds: false, expanded: false, parent: false })),
      ...rows().map((r) => ({ key: labelRovingKey(r.path), opens: r.selectable, depth: r.depth, folds: r.hasChildren, expanded: r.expanded })),
      ...groups().flatMap((g) =>
        g.rows.map((r) => ({ key: labelRovingKey(r.path, g.accountId), opens: r.selectable, depth: r.depth, folds: r.hasChildren, expanded: r.expanded })),
      ),
    ],
    selectedKey: () => {
      if (app.page() !== "mail" || app.calendarVisible()) return "";
      const labelId = labelIdOfMailbox(app.mailbox());
      if (labelId === "") return app.query() === "" ? mailboxRovingKey(app.mailbox()) : "";
      const row = rows().find((r) => r.selectable && r.id === labelId);
      return row ? labelRovingKey(row.path) : "";
    },
    open: (target) => {
      if (target.key.startsWith("mailbox:")) {
        app.search("");
        app.openMailbox(target.key.slice("mailbox:".length));
      } else {
        const row = rows().find((r) => labelRovingKey(r.path) === target.key);
        if (row?.selectable) mailboxStore.selectLabel(row.id);
        for (const g of groups()) {
          const r = g.rows.find((r) => labelRovingKey(r.path, g.accountId) === target.key);
          if (r?.selectable) openAccountLabel(g.accountId, r.id);
        }
      }
    },
    fold: (target) => {
      const key = target.key.slice("label:".length);
      mailboxStore.toggleFolder(key.slice(key.indexOf("\u0000") + 1));
    },
    // The app's key router owns the keys: the arrows are a layer over it.
    bindKeys: (keys) => pushKeyLayer(keys),
  });

  // Ctrl+1 to Ctrl+9 open the rows the chips number; Alt+A opens the switcher.
  registerCommand("goMailbox", ({ slot }) => void mailboxStore.goSlot(slot));
  registerCommand("switchAccount", () => switcherOpen.set(true));

  // Escape closes this feature's popups first (the router's escape order).
  registerEscape(closeMailboxPopups);

  // A switch closes the label popups: they answer to the account they were opened for.
  effect(() => {
    accountId();
    untracked(closeLabelPopups);
  });
  // Another list closes the message pickers: their answer would run on the
  // account open then, not on the one the messages are in.
  effect(() => {
    accountId();
    app.unified();
    app.mailbox();
    app.query();
    untracked(closeMessagePickers);
  });

  return (
    <View testID="mailbox-sidebar" class="flex-1" accessibilityLabel="Mailboxes" role="navigation"
      style={{ width: props.reveal !== undefined && !collapsed() ? props.expandedWidth : undefined }}>
      <Scroll class="flex-1" contentClass={cx(sizedBox("pt-1.5", "pt", 6), sizedBox("pb-2", "pb", 8))}>
        <NavList accessibilityLabel="Mailboxes and labels" roving={roving}>
        <Each of={mailboxStore.mailboxes()} key={(b: MailboxEntry) => b.key}>
          {(box) => <MailboxRow box={box()} collapsed={collapsed()} />}
        </Each>
        <If when={rows().length > 0}>
          <View class="py-1.5">
            <Separator />
          </View>
          <If when={!collapsed()} else={<View class={HEIGHT.medium} />}>
            <View style={{ opacity: props.reveal ?? 1 }}><SectionHeading label="Labels" testID="labels-heading" /></View>
          </If>
          <Each of={rows()} key={(r: LabelRow) => `${r.path}\u0000${r.id}`}>
            {(row) => (
              <LabelRowView
                row={row()}
                collapsed={collapsed()}
                monitored={row().selectable && mailboxStore.isMonitored(accountId(), row().id)}
              />
            )}
          </Each>
        </If>
        <If when={groups().length > 0}>
          <View class="py-1.5">
            <Separator />
          </View>
          <Each of={groups()} key={(g: LabelGroup) => g.accountId}>
            {(group) => (
              <View>
                <If when={!collapsed()} else={<View class={HEIGHT.medium} />}>
                  <View style={{ opacity: props.reveal ?? 1 }}>
                    <SectionHeading label={groups().length > 1 ? group().title : "Labels"} testID={`labels-heading-${group().accountId}`} />
                  </View>
                </If>
                <Each of={group().rows} key={(r: LabelRow) => `${r.path}\u0000${r.id}`}>
                  {(row) => (
                    <LabelRowView
                      row={row()}
                      accountId={group().accountId}
                      collapsed={collapsed()}
                      monitored={row().selectable && mailboxStore.isMonitored(group().accountId, row().id)}
                    />
                  )}
                </Each>
              </View>
            )}
          </Each>
        </If>
        </NavList>
      </Scroll>
      <View class="border-t border-border py-1.5">
        <If when={calendarAvailable()}>
          <NavRow
            testID="sidebar-calendar"
            label="Calendar"
            icon="calendar"
            hue="rose"
            selected={app.calendarVisible()}
            collapsed={collapsed()}
            onPress={() => app.openPage("calendar")}
          />
        </If>
        {/* On the rail the avatar sits on the icons' centre line. */}
        <View class={cx(sizedBox("h-[46px]", "h", 46), "justify-center overflow-hidden", collapsed() ? cx("items-center", sizedBox("w-11", "w", 44)) : "px-px")}>
          {/* The address's home while the sidebar shows: the switcher (Alt+A) opens from it. */}
          <If when={props.switcher !== false} else={<AccountFooter collapsed={collapsed()} />}>
            <AccountSwitcher placement="top" align="start" trigger={<AccountFooter collapsed={collapsed()} />} />
          </If>
        </View>
      </View>
    </View>
  );
}

/** The sidebar's dialogs and the message pickers. Mounted beside the panes: a narrow window hides the sidebar with whatever is in it. */
export function MailboxDialogs() {
  return (
    <>
      <NamePromptDialog />
      <LabelMoveDialog />
      <MovePicker />
      <LabelPicker />
    </>
  );
}
