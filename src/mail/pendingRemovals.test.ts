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

test("a new reply, Undo and expiry each let the row show again", () => {
  const p = new PendingRemovals();
  const change = p.add("one", "inbox", [row("thread", 2), row("old")]);
  p.settle(change, [], 1);
  const next = [row("thread", 3), row("old")];
  expect(p.apply("one", "inbox", next, 2, 3)).toEqual([next[0]]);
  expect(p.apply("one", "inbox", next, 4, MAX_AGE + 2)).toEqual(next);
  const undo = p.add("one", "inbox", next);
  p.drop(undo);
  expect(p.apply("one", "inbox", next)).toEqual(next);
});
