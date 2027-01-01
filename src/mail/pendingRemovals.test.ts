import { expect, test } from "nsh/test";
import { PendingRemovals } from "./pendingRemovals";
import { MAX_AGE } from "./pendingFlags";
import type { Summary } from "./listModel";

const row = (id: string, count?: number) => ({ id, thread: count ? { count } : null }) as Summary;

test("a stale listing hides only the rows that moved, in their original account and folder", () => {
  const p = new PendingRemovals();
  const rows = [row("a"), row("b")];
  const change = p.add("one", "inbox", rows);
  expect(p.apply("one", "inbox", rows)).toEqual([]);
  p.settle(change, ["b"], 10);
  expect(p.apply("two", "inbox", rows, 11, 12)).toEqual(rows);
  expect(p.apply("one", "archive", rows, 11, 12)).toEqual(rows);
  // A page missing the row and a request begun before the move prove nothing.
  p.apply("one", "inbox", [], undefined, 12);
  p.apply("one", "inbox", [], 9, 12);
  expect(p.apply("one", "inbox", rows, 12, 13)).toEqual([rows[1]]);
  // Once confirmed, a message moved back elsewhere shows again.
  p.apply("one", "inbox", [rows[1]], 14, 15);
  expect(p.apply("one", "inbox", rows, 16, 17)).toEqual(rows);
});

test("a new reply, clear and expiry each let the row show again", () => {
  const p = new PendingRemovals();
  const change = p.add("one", "inbox", [row("thread", 2), row("old")]);
  p.settle(change, [], 1);
  const next = [row("thread", 3), row("old")];
  expect(p.apply("one", "inbox", next, 2, 3)).toEqual([next[0]]);
  expect(p.apply("one", "inbox", next, 4, MAX_AGE + 2)).toEqual(next);
  const inbox = p.add("one", "inbox", [row("a"), row("b")]);
  p.add("one", "work", [row("a")]);
  p.add("two", "inbox", [row("a")]);
  // Clearing ends that account's earlier removals for those ids in every query.
  p.clear("one", ["a"]);
  p.settle(inbox, [], 5);
  expect(p.apply("one", "inbox", [row("a"), row("b")], 6, 7)).toEqual([row("a")]);
  expect(p.apply("one", "work", [row("a")], 6, 7)).toEqual([row("a")]);
  expect(p.apply("two", "inbox", [row("a")], 6, 7)).toEqual([]);
});
