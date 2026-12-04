// All mailboxes: the dock opens on the message's own mailbox, never the
// clicked row's mailbox for the whole selection (#593).
import { expect, test } from "nsh/test";
import { assistant } from "./store";
import { unifiedId } from "../../mail/unified";

const A = "imap:ada@example.com";
const B = "imap:bob@example.com";

test("a unified id opens the dock on its own mailbox", () => {
  assistant.openFor(unifiedId(A, "m1"), "Hello", "");
  const target: any = assistant.target();
  expect(target.accountId).toBe(A);
  expect(target.ids).toEqual(["m1"]);
  assistant.close();
});

test("a selection from one mailbox opens with that mailbox's own ids", () => {
  assistant.openForSelection([unifiedId(A, "m1"), unifiedId(A, "m2")], "");
  const target: any = assistant.target();
  expect(target.accountId).toBe(A);
  expect(target.ids).toEqual(["m1", "m2"]);
  assistant.close();
});

test("a selection across mailboxes is refused", () => {
  assistant.openFor(unifiedId(B, "m9"), "Before", "");
  assistant.openForSelection([unifiedId(A, "m1"), unifiedId(B, "m2")], A);
  const target: any = assistant.target();
  expect(target.accountId).toBe(B);
  expect(target.ids).toEqual(["m9"]);
  assistant.close();
});
