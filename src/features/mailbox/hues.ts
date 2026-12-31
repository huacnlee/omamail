// The color of each mailbox and label in Apple's look (ui `Hue`): the same one in
// the sidebar, on its rail and in the phone's menu. Mailboxes are told apart by
// their key, whatever the provider calls them.
import { hueOf, type Hue } from "../../ui";

const MAILBOX_HUES: Record<string, Hue> = {
  inbox: "blue", unread: "cyan", starred: "amber", drafts: "orange", sent: "mint", archive: "violet", all: "violet",
  spam: "rose", trash: "slate", later: "magenta", aside: "amber", feed: "mint", papertrail: "violet",
};

export function mailboxHue(key: string): Hue {
  return MAILBOX_HUES[key] ?? "slate";
}

/**
 * A label's color, from its top level's name: a label and those under it share
 * one. Servers nest with "/" or ".", and some keep every folder under INBOX.
 */
export function labelHue(name: string): Hue {
  return hueOf(name.replace(/^inbox[./]/i, "").split(/[./]/)[0]!);
}
