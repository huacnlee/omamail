// The rows of a message's context menu (port of omarchy/ui/components/MessageMenu.qml).
//
// The menu is bound to the message it opened for (`listStore.menuTarget()`),
// never to a list index: when that message leaves the list while the menu is
// open, every row goes inert and the menu says so, so nothing acts on whatever
// row slid into its place. Each choice checks the target again before acting.
//
// While it is open, the keys its rows show are the menu's: they run the row,
// for the menu's message, and never reach the one under the list's cursor.
import { cleanup, effect, untracked } from "nsh";
import { app } from "../../app/store";
import { pushKeyLayer } from "../../keys/commands";
import { byId, nshKeystroke } from "../../keys/keymap";
import { composeWindowFocused } from "../../keys/router";
import * as M from "../../mail/listModel";
import { MenuItem as UiMenuItem, MenuLabel, MenuSeparator, type MenuItemProps } from "../../ui";
import { assistant } from "../assistant/store";
import { openCompose } from "../compose/store";
import { listStore } from "./store";

/** The bindings whose keys the menu takes, whether or not it has their row now. */
const COMMANDS = ["reply", "replyAll", "forward", "archive", "moveToLabel", "trash", "markRead", "markUnread", "star", "openInBrowser"];

export function RowMenu() {
  const target = () => listStore.menuTarget();
  const row = () => listStore.rowFor(target());
  const gone = () => target() !== "" && row() === null;
  /** The rows the menu acts on: the checked set when the target is in it. */
  const ids = () => M.reachedIds(app.checked(), target());
  const rows = () => M.summariesById(listStore.messages(), ids());
  const caps = () => listStore.capabilitiesFor(target());
  const view = () => listStore.view();
  const plural = () => ids().length > 1;

  /** Runs `work` only while the target is still in the list. */
  const guarded = (work: (id: string) => void) => () => {
    const id = untracked(target);
    if (id === "" || !untracked(() => listStore.rowFor(id))) return;
    work(id);
  };
  const run = (action: string) => guarded(() => listStore.act(action, untracked(ids)));
  const reply = (mode: "reply" | "replyAll" | "forward") =>
    guarded((id) => {
      const owner = listStore.ownerOf(id);
      openCompose({ accountId: owner.accountId, replyTo: { accountId: owner.accountId, messageId: owner.sourceId, mode, summary: untracked(row) } });
    });

  const archived = () => M.allArchived(rows(), view());
  const trashed = () => M.allInTrash(rows(), view());
  const allUnread = () => rows().length > 0 && rows().every((r) => r.unread);
  const star = () => M.starActionFor(rows());

  /** The rows on the menu now, by the key each shows. */
  const keyed = new Map<string, MenuItemProps>();
  const MenuItem = (props: MenuItemProps) => {
    const key = untracked(() => props.shortcut)?.replace("-", "+");
    if (key) {
      keyed.set(key, props);
      cleanup(() => {
        if (keyed.get(key) === props) keyed.delete(key);
      });
    }
    return <UiMenuItem {...props} />;
  };
  const choose = (key: string) => {
    const item = keyed.get(key);
    if (!item || item.disabled) return;
    item.onSelect?.();
    listStore.setMenuTarget("");
  };
  effect(() => {
    // A draft's own window keeps the keys typed there.
    if (target() === "" || composeWindowFocused()) return;
    // A row shows its binding's first key; the others (Ctrl+Backspace) run it too.
    return untracked(() => pushKeyLayer(Object.fromEntries(COMMANDS.flatMap((id) => {
      const keys = byId(id)!.keys.map(nshKeystroke);
      return keys.map((key) => [key, () => choose(keys[0])]);
    }))));
  });

  return (
    <>
      <If when={gone()}>
        <MenuLabel label="This message is no longer in the list" />
      </If>
      <If when={!!row()?.isDraft && !plural()}>
        <MenuItem label="Continue editing" disabled={gone()} onSelect={guarded((id) => {
          const owner = listStore.ownerOf(id);
          openCompose({ accountId: owner.accountId, draftId: owner.sourceId });
        })} />
        <MenuSeparator />
      </If>
      <If when={!plural()}>
        <MenuItem label="Reply" shortcut="r" disabled={gone()} onSelect={reply("reply")} />
        <MenuItem label="Reply all" shortcut="a" disabled={gone()} onSelect={reply("replyAll")} />
        <MenuItem label="Forward" shortcut="f" disabled={gone()} onSelect={reply("forward")} />
        <MenuSeparator />
      </If>
      <If when={caps().archive && !archived() && !trashed()}>
        <MenuItem label="Archive" shortcut="e" disabled={gone()} onSelect={run("archive")} />
      </If>
      <If when={caps().archive && archived()}>
        <MenuItem label={M.actionName("unarchive", M.plainMailbox(view()) === "")} shortcut="e" disabled={gone()} onSelect={run("unarchive")} />
      </If>
      <If when={caps().move && !trashed()}>
        <MenuItem label="Move to..." shortcut="v" disabled={gone()} onSelect={guarded(() => listStore.openMove(untracked(ids)))} />
      </If>
      <If when={trashed()}>
        <MenuItem label="Restore" shortcut="d" disabled={gone()} onSelect={run("untrash")} />
      </If>
      <If when={!trashed()}>
        <MenuItem label="Move to trash" shortcut="d" danger disabled={gone()} onSelect={run("trash")} />
      </If>
      <If when={caps().spam && M.plainMailbox(view()) !== "spam"}>
        <MenuItem label="Report spam" danger disabled={gone()} onSelect={run("spam")} />
      </If>
      <MenuSeparator />
      <If when={allUnread()} else={<MenuItem label="Mark as unread" shortcut="shift-u" disabled={gone()} onSelect={run("markUnread")} />}>
        <MenuItem label="Mark as read" shortcut="shift-i" disabled={gone()} onSelect={run("markRead")} />
      </If>
      <If when={caps().star}>
        <MenuItem label={star() === "unstar" ? "Unstar" : "Star"} shortcut="s" disabled={gone()} onSelect={run(star())} />
      </If>
      <MenuSeparator />
      <MenuItem
        label="Ask AI..."
        disabled={gone() || !assistant.available()}
        onSelect={guarded((id) => {
          const owner = listStore.ownerOf(id);
          const list = untracked(ids);
          // Unified ids go through whole: the dock splits them and refuses a mix of mailboxes.
          if (list.length > 1) assistant.openForSelection(list, owner.accountId);
          else assistant.openFor(owner.sourceId, String(untracked(row)?.subject ?? ""), owner.accountId);
        })}
      />
      <If when={caps().web && !plural()}>
        <MenuItem label="Open in browser..." shortcut="b" disabled={gone()} onSelect={guarded((id) => void listStore.openInBrowser(id))} />
      </If>
    </>
  );
}
