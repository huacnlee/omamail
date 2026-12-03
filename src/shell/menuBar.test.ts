// The application menu lists the keymap: NSH's design guides make the menu
// bar where people find a shortcut, so a row added to BINDINGS without a menu
// item is a command nobody can discover.
import { expect, test } from "nsh/test";
import type { MenuItem } from "nsh/desktop";
import { BINDINGS } from "../keys/keymap";
import { commandsOf, menuBar, OFF_MENU } from "./menuBar";

function walk(items: readonly MenuItem[], out: MenuItem[] = []): MenuItem[] {
  for (const item of items) {
    out.push(item);
    const submenu = (item as { submenu?: MenuItem[] }).submenu;
    if (submenu) walk(submenu, out);
  }
  return out;
}

test("every keymap command is in the application menu, with one of its keys", () => {
  const items = walk(menuBar());
  const listed = new Set(items.flatMap(commandsOf));
  const missing = BINDINGS.map((b) => b.id).filter((id) => !OFF_MENU.includes(id) && !listed.has(id));
  expect(missing).toEqual([]);
  // The account and mailbox digits are listed per account and per mailbox,
  // which a run without accounts has none of; Switch Account stands for them.
  expect(listed.has("switchAccount")).toBe(true);
});

test("the menu follows NSH's standard layout", () => {
  const titles = menuBar().map((item) => (item as { label?: string }).label);
  expect(titles).toEqual(["Omamail", "File", "Edit", "View", "Message", "Calendar", "Go", "Window", "Help"]);
});

test("a command's item is disabled while its key is not bound", () => {
  // No window is open here, so the router binds nothing: every command item
  // must be off, or AppKit would run a bare key typed into a field.
  for (const item of walk(menuBar())) {
    if (commandsOf(item).length > 0) expect((item as { disabled?: boolean }).disabled).toBe(true);
  }
});
