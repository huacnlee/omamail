// All mailboxes: what the reader hands the AI names mail as its own mailbox
// does. The backend refuses a summary whose id is not the one asked about
// (`agent_context_invalid`), so a list id left in it fails every question.
import { expect, test } from "nsh/test";
import { app } from "../../app/store";
import { unifiedId } from "../../mail/unified";
import { host } from "../assistant/host";
import { listStore } from "../list/store";
import { registerReaderAssistant } from "./assistant";
import { previewMessage, reader } from "./store";
import { RESOURCE } from "./fixtures/sample";

const A = "imap:ada@example.com";
const B = "imap:bob@example.com";
const row = (id: string, members: string[]) => ({
  id, threadId: "t1", subject: "Lunch", date: new Date(1), internalDate: 1, labelIds: [],
  thread: { id: "t1", count: members.length, unread: false, flagged: false, memberIds: members },
}) as any;

test("in All mailboxes the AI gets the mailbox's own message and thread ids", () => {
  app.setAccounts([A, B].map((id) => ({ id, email: id.slice(5), provider: "imap", label: id })));
  listStore.preview({ [A]: [row("7.2:INBOX", ["7.1:INBOX", "7.2:INBOX"])], [B]: [] });
  registerReaderAssistant();
  expect(app.unified()).toBe(true);
  expect(listStore.messages().map((m) => m.id)).toEqual([unifiedId(A, "7.2:INBOX")]);

  const own = { id: "7.2:INBOX", thread: { memberIds: ["7.1:INBOX", "7.2:INBOX"] } };
  // Asked about from the list, then while it is the open message.
  expect(host().summary(A, "7.2:INBOX")).toMatchObject(own);
  previewMessage(unifiedId(A, "7.2:INBOX"), RESOURCE);
  expect(reader.owner()).toEqual({ accountId: A, sourceId: "7.2:INBOX" });
  expect(host().summary(A, "7.2:INBOX")).toMatchObject(own);
});
