// One message summary in the list (port of omarchy/ui/components/MessageRow.qml),
// drawn by ui's `ListRow` (fixed height, flush, quick actions over the metadata).
//
// Rows are recycled cells of a virtualized `List`: nothing here keeps state of
// its own. Hover, cursor, selection and checks are read from the stores by
// the row's id, so a cell reused for another message shows that message's
// state. Every row has the same height; quick actions overlay the trailing
// metadata in place, so text never moves when they appear.
import { platform, signal, Text, untracked, View } from "nsh";
import { Haptics } from "nsh/mobile";
import { app } from "../../app/store";
import type { Summary } from "../../mail/listModel";
import * as M from "../../mail/listModel";
import { rowIsConversation } from "../../mail/unified";
import { appleLook, Checkbox, Icon, ControlledContextMenu, ListRow, listRowHeight, cx, scaled, ShortcutTooltip, SwipeRow, touchUI, type RowQuickAction, type SwipeAction, TEXT } from "../../ui";
import { messageDrag } from "../mailbox/drag";
import { localeHourCycle } from "../calendar/time";
import { RowMenu } from "./RowMenu";
import { listStore } from "./store";

/** A message row's height (ListRow's `fixedHeight`, scaled with the base size):
 * 96pt with a snippet, 74pt without, so a row without one leaves no blank line.
 * Known from the row's content, so the cursor's reveal needs no measuring. */
export const rowHeightOf = (row: { snippet?: string | null }): number => listRowHeight(!!row.snippet);
/** The estimate for rows not laid out yet: the common row, with a snippet. */
export const rowHeight = (): number => listRowHeight(true);

/** The list's width (every row's: rows are flush and full width), from the list's layout; 0 before it. */
export const listWidth = signal(0);

/**
 * The unified list's mailbox label at most a third of the row (Qt's
 * MessageRow: min(implicit width, row / 3)): its own width below that, so a
 * usual name never elides, and a long one leaves the sender the rest.
 */
export function sourceLabelCap(rowWidth: number): number | undefined {
  return rowWidth > 0 ? Math.floor(rowWidth / 3) : undefined;
}

/** The id under the pointer, "" for none: one for the whole list, keyed by id. */
export const hoveredId = signal("");

export interface MessageRowProps {
  item: () => Summary;
  index: () => number;
}

export function MessageRow(props: MessageRowProps) {
  const id = () => props.item().id;
  const touch = touchUI();
  const row = () => props.item();
  const time = () => M.rowTime(row(), localeHourCycle());
  const selected = () => app.selectedId() === id() && app.readerOpen();
  // A touch layout draws the cursor only while a hardware keyboard drives the
  // list: after a tap, Back from the reader leaves the cursor on the message
  // just read, and its fill would stay on that row as if it were still open
  // (as Mail, the list comes back plain). The next key shows it again.
  const cursor = () => app.cursorId() === id() && (!touch || app.keyboardDriven());
  const checked = () => app.checked().includes(id());
  const menuOpen = () => listStore.menuTarget() === id();
  const selectionMode = () => app.checked().length > 0;
  const filled = () => selected() || cursor() || checked() || menuOpen();
  const caps = () => listStore.capabilitiesFor(id());
  const view = () => listStore.view();
  const archiveVerb = () => M.keyActionFor("archive", [row()], view());
  const trashVerb = () => M.keyActionFor("trash", [row()], view());
  const starVerb = () => M.starActionFor([row()]);
  const count = () => M.badgeCount(row());

  const quickActions = (): RowQuickAction[] => {
    const actions: RowQuickAction[] = [];
    if (caps().archive) {
      actions.push({
        name: "archive",
        label: M.actionName(archiveVerb(), M.plainMailbox(view()) === ""),
        icon: archiveVerb() === "unarchive" ? "inbox" : "archive",
        shortcut: "e",
        onPerform: () => listStore.act(untracked(archiveVerb), [untracked(id)]),
      });
    }
    actions.push({
      name: "trash",
      label: M.actionName(trashVerb()),
      icon: trashVerb() === "untrash" ? "undo" : "trash",
      shortcut: "d",
      onPerform: () => listStore.act(untracked(trashVerb), [untracked(id)]),
    });
    if (caps().star) {
      actions.push({
        name: "star",
        label: starVerb() === "unstar" ? "Unstar" : "Star",
        icon: "star",
        selected: row().starred,
        shortcut: "s",
        onPerform: () => listStore.act(untracked(starVerb), [untracked(id)]),
      });
    }
    return actions;
  };

  // A phone's row: swipes for the common actions (as Mail), a long press to
  // start ticking rows, and a tap that ticks while ticking. The pointer's
  // drag to the sidebar, middle click and right-click menu are the desktop's.
  const readSwipe = (): SwipeAction => {
    const unread = row().unread;
    return {
      name: "read",
      label: unread ? "Read" : "Unread",
      icon: unread ? "read" : "unread",
      tone: "primary",
      onPerform: () => listStore.act(unread ? "markRead" : "markUnread", [untracked(id)]),
    };
  };
  const trashSwipe = (): SwipeAction => ({
    name: "trash",
    // Short under the glyph: "Trash", or "Restore" in the trash.
    label: trashVerb() === "untrash" ? "Restore" : "Trash",
    icon: trashVerb() === "untrash" ? "undo" : "trash",
    tone: trashVerb() === "untrash" ? "primary" : "danger",
    removes: true,
    onPerform: () => listStore.act(untracked(trashVerb), [untracked(id)]),
  });
  function longPress() {
    if (untracked(selectionMode)) return;
    if (!platform.desktop) Haptics.selection();
    listStore.toggleCheck(untracked(id));
  }

  const label = () => {
    const parts = [row().unread ? "Unread" : "", M.senderText(row()), row().subject || "(no subject)", time()];
    if (row().starred) parts.push("starred");
    if (count() > 1) parts.push(count() + " messages");
    if (app.unified() && row().sourceLabel) parts.push(String(row().sourceLabel));
    return parts.filter((p) => p !== "").join(", ");
  };

  function press(e: { modifiers: { control: boolean; platform: boolean; shift: boolean } }) {
    app.setKeyboardDriven(false);
    if (touch && untracked(selectionMode)) {
      listStore.toggleCheck(untracked(id));
      return;
    }
    if (e.modifiers.control || e.modifiers.platform) {
      listStore.toggleCheck(id());
      return;
    }
    if (e.modifiers.shift) {
      listStore.checkRange(id());
      return;
    }
    app.select(id());
  }

  function dragRows() {
    const ids = M.reachedIds(untracked(() => app.checked()), id());
    return M.summariesById(untracked(() => listStore.messages()), ids)
      .map((r) => ({ id: r.id, unread: r.unread, starred: r.starred, labelIds: r.labelIds }));
  }

  const rowView = (
    <ListRow
      testID={"message-row-" + props.index()}
      role="row"
      fixedHeight
      flush
      // Ticking rows (Qt's selection mode): the checkbox ends the title line on
      // every row, always shown; otherwise `quickActions` overlay the metadata.
      accessibilityLabel={label()}
      overline={M.senderText(row())}
      person={{ name: M.senderText(row()), email: row().from?.email }}
      meta={
        <>
          <If when={app.unified() && !!row().sourceLabel}>
            <View
              testID={"message-row-" + props.index() + "-source"}
              tooltip={<ShortcutTooltip label={String(row().sourceLabel ?? "")} />}
              style={{ maxWidth: sourceLabelCap(listWidth()) }}
              class="shrink-0 min-w-0 self-center"
            >
              <Text class={cx(TEXT.caption, "line-clamp-1")}>{String(row().sourceLabel ?? "")}</Text>
            </View>
          </If>
          {/* A starred row keeps a quiet mark on the trailing spine, named for screen
              readers (as Qt, not while ticking rows). */}
          <If when={caps().star && row().starred && !selectionMode()}>
            <Icon name="star" filled size={scaled(12)} label="Starred" class={appleLook() ? "text-hue-amber" : "text-primary"} />
          </If>
        </>
      }
      threadCount={rowIsConversation(row()) ? count() : 0}
      time={time()}
      timeTooltip={<ShortcutTooltip label={M.fullTime(row().date, localeHourCycle())} />}
      title={row().subject || "(no subject)"}
      detail={row().snippet}
      unread={row().unread}
      // As Qt's MessageRow: one fill for the reader's row, the cursor, checked
      // rows and the menu's row (so ListRow's cursor bar stays off; hover is its own wash).
      selected={filled()}
      checked={checked()}
      onPress={press}
      onLongPress={touch ? longPress : undefined}
      onMouseUp={(e) => {
        if (e.button === "middle" && caps().archive) listStore.actSlot("archive", [id()]);
      }}
      onMouseEnter={() => hoveredId.set(id())}
      onMouseLeave={() => {
        if (untracked(hoveredId) === id()) hoveredId.set("");
      }}
      onMouseMove={(e) => {
        if (messageDrag.active()) messageDrag.move(e.pagePosition);
      }}
      panActivation={touch ? undefined : { activeOffsetX: 12, failOffsetY: 10 }}
      onPanStart={touch ? undefined : () => messageDrag.begin(dragRows())}
      onPanEnd={touch ? undefined : (e) => {
        if (e.cancelled) {
          messageDrag.cancel();
          return;
        }
        messageDrag.move({ x: e.origin.x + e.translation.x, y: e.origin.y + e.translation.y });
        const target = messageDrag.end();
        if (!target) return;
        const ids = M.reachedIds(untracked(() => app.checked()), untracked(id));
        listStore.act(target.kind === "label" ? M.MOVE_PREFIX + target.key : target.verb, ids);
      }}
      // Quick actions over the trailing metadata: ListRow shows them while the row
      // is hovered, selected or focused, for the pointer (no Tab stops); screen
      // readers get them as the row's actions. Each is also in the row menu and
      // the keymap (e, d, s). Ticking rows show the checkbox instead.
      quickActions={selectionMode() ? undefined : quickActions()}
      // A phone has no hover: the swipes and the selection bar replace the lane;
      // screen readers keep the row's actions.
      laneHidden={touch}
      actions={
        <If when={selectionMode()}>
          {/* A zero-height box centred on the title's line: the checkbox is taller
              than the line and must not push the row's three lines apart. */}
          <View
            class="h-0 justify-center"
            tooltip={<ShortcutTooltip label="Select · ctrl+click toggles; shift+click selects or clears a range" shortcut="x" />}
          >
            <Checkbox
              label=""
              accessibilityLabel={"Select " + (row().subject || "message")}
              checked={checked()}
              onChange={() => listStore.toggleCheck(untracked(id))}
            />
          </View>
        </If>
      }
    />
  );

  return (
    // Controlled by the message's identity: a recycled cell showing another
    // message is closed, since its id is no longer the menu's target.
    <ControlledContextMenu
      open={menuOpen()}
      onOpenChange={(open) => {
        const own = untracked(id);
        if (open) listStore.setMenuTarget(own);
        else if (untracked(() => listStore.menuTarget()) === own) listStore.setMenuTarget("");
      }}
      menu={<RowMenu />}
      // A phone's long press ticks the row instead (the selection bar has the actions).
      disabled={touch}
    >
      {touch ? (
        <SwipeRow
          testID={"message-row-" + props.index() + "-swipe"}
          resetKey={id()}
          disabled={selectionMode()}
          leading={readSwipe()}
          trailing={trashSwipe()}
        >
          {rowView}
        </SwipeRow>
      ) : rowView}
    </ControlledContextMenu>
  );
}
