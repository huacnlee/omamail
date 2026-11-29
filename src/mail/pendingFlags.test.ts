import { expect, test } from "nsh/test";
import { MAX_AGE, PendingFlags } from "./pendingFlags";
import type { Summary } from "./listModel";

const row = (id: string, fields: Partial<Summary> = {}) => ({ id, unread: true, starred: false, labelIds: ["INBOX", "UNREAD"], ...fields }) as Summary;

test("a reload that still shows a row unread keeps the read it was given, until the server shows it", () => {
  const p = new PendingFlags();
  p.add("a", ["m1"], "markRead", 0);
  const stale = p.apply("a", [row("m1"), row("m2")], "", 10);
  expect(stale[0].unread).toBe(false);
  expect(stale[0].labelIds).toEqual(["INBOX"]);
  expect(stale[1].unread).toBe(true);
  // The server agrees: the change is let go, so a later unread from elsewhere shows.
  p.apply("a", [row("m1", { unread: false, labelIds: ["INBOX"] })], "", 20);
  expect(p.apply("a", [row("m1")], "", 30)[0].unread).toBe(true);
});

test("a failed change, another account and an old change are not applied", () => {
  const p = new PendingFlags();
  p.add("a", ["m1"], "markRead", 0);
  expect(p.apply("b", [row("m1")], "", 10)[0].unread).toBe(true);
  p.drop("a", ["m1"], "markRead");
  expect(p.apply("a", [row("m1")], "", 10)[0].unread).toBe(true);
  p.add("a", ["m1"], "markRead", 0);
  expect(p.apply("a", [row("m1")], "", MAX_AGE + 1)[0].unread).toBe(true);
});

test("the later of two opposite changes wins, and removals are not kept", () => {
  const p = new PendingFlags();
  p.add("a", ["m1"], "markRead", 0);
  p.add("a", ["m1"], "markUnread", 1);
  expect(p.apply("a", [row("m1", { unread: false, labelIds: ["INBOX"] })], "", 5)[0].unread).toBe(true);
  p.add("a", ["m2"], "archive", 0);
  const same = [row("m2")];
  expect(p.apply("a", same, "", 5)).toBe(same);
});

test("the list's own cache echoing a change does not retire it: the stale live answer after it still gets it", () => {
  const p = new PendingFlags();
  p.add("a", ["m1"], "markRead", 0);
  // The cache paint: the optimistic row the list wrote back.
  p.apply("a", [row("m1", { unread: false, labelIds: ["INBOX"] })], "", 5, false);
  // The live answer, still behind.
  expect(p.apply("a", [row("m1")], "", 10)[0].unread).toBe(false);
});

test("a conversation that gained a message since keeps its dot for the new reply", () => {
  const p = new PendingFlags();
  const thread = (count: number) => ({ id: "t", count, unread: true, flagged: false, memberIds: [] });
  p.add("a", ["m1"], "markRead", 0, [row("m1", { thread: thread(2) } as any)]);
  expect(p.apply("a", [row("m1", { thread: thread(2) } as any)], "", 5)[0].unread).toBe(false);
  expect(p.apply("a", [row("m1", { thread: thread(3) } as any)], "", 10)[0].unread).toBe(true);
});

test("changes older than MAX_AGE are let go even when their row never comes back", () => {
  const p = new PendingFlags();
  p.add("a", ["m1"], "markRead", 0);
  p.add("b", ["m2"], "star", MAX_AGE + 1);
  expect((p as any).byAccount.has("a")).toBe(false);
  expect((p as any).byAccount.has("b")).toBe(true);
});
