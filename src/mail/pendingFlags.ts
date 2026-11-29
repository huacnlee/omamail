// Flag changes the list made optimistically that the server may not show yet.
//
// A Gmail change is queued and settles later, and a search index lags behind
// the mailbox: a reload in between (a push, F5, a revalidation) can bring a
// row back as it was, so the message just opened shows its unread dot again.
// Each change is kept per row until a reload shows the server agreeing, the
// change fails, or MAX_AGE passes; until then the reloaded row gets it again.
// Only the flags a row keeps when it changes are here (read, starred): a
// change that removes the row from the view is the list's own business.
// The list's own cache echoes the change back, so only a live answer from
// the server can retire one (`retire`); a cache paint only applies them.
// A conversation that gained or lost a message since is a different row:
// its new reply keeps its dot.
import { rowAfterAction, type Summary } from "./listModel";

export const FLAG_ACTIONS = ["markRead", "markUnread", "star", "unstar"] as const;
/** How long a change waits for the server to show it before it is let go. */
export const MAX_AGE = 60000;

interface Pending {
  action: string;
  at: number;
  /** The conversation's message count when it changed, if it is one. */
  count?: number;
}

function countOf(row: Summary): number | undefined {
  const thread: any = row.thread;
  return thread && typeof thread === "object" && typeof thread.count === "number" ? thread.count : undefined;
}

export function isFlagAction(action: string): boolean {
  return (FLAG_ACTIONS as readonly string[]).includes(action);
}

/** Whether `row` already shows what `action` set. */
export function shows(row: Summary, action: string): boolean {
  if (action === "markRead") return row.unread !== true;
  if (action === "markUnread") return row.unread === true;
  if (action === "star") return row.starred === true;
  if (action === "unstar") return row.starred !== true;
  return true;
}

/** The pending flag changes of the list, by account and the provider's row id. */
export class PendingFlags {
  private byAccount = new Map<string, Map<string, Pending[]>>();

  /** `ids` (the provider's) were just changed by `action`; a later change of the same flag replaces it.
   * `rows`, when given, are the rows as they were, in the same order: a conversation's count is kept. */
  add(accountId: string, ids: readonly string[], action: string, now = Date.now(), rows: readonly Summary[] = []) {
    if (!isFlagAction(action)) return;
    this.prune(now);
    const byRow = this.byAccount.get(accountId) ?? new Map<string, Pending[]>();
    const opposite = action === "markRead" ? "markUnread" : action === "markUnread" ? "markRead" : action === "star" ? "unstar" : "star";
    ids.forEach((id, i) => {
      const kept = (byRow.get(id) ?? []).filter((p) => p.action !== action && p.action !== opposite);
      const count = rows[i] ? countOf(rows[i]) : undefined;
      kept.push(count === undefined ? { action, at: now } : { action, at: now, count });
      byRow.set(id, kept);
    });
    this.byAccount.set(accountId, byRow);
  }

  /** Changes older than MAX_AGE go, whether or not their row came back. */
  private prune(now: number) {
    for (const [accountId, byRow] of this.byAccount) {
      for (const [id, list] of byRow) {
        const kept = list.filter((p) => now - p.at <= MAX_AGE);
        if (kept.length > 0) byRow.set(id, kept);
        else byRow.delete(id);
      }
      if (byRow.size === 0) this.byAccount.delete(accountId);
    }
  }

  /** The change did not happen (it failed, or was undone): stop applying it. */
  drop(accountId: string, ids: readonly string[], action: string) {
    const rows = this.byAccount.get(accountId);
    if (!rows) return;
    for (const id of ids) {
      const kept = (rows.get(id) ?? []).filter((p) => p.action !== action);
      if (kept.length > 0) rows.set(id, kept);
      else rows.delete(id);
    }
  }

  /** Rows as a reload brought them, with the changes the server does not show yet applied
   * again. A change older than MAX_AGE, or on a conversation whose count changed, is let go;
   * with `retire` (a live answer, not the cache) so is one the server shows. */
  apply(accountId: string, rows: Summary[], sourceLabelId = "", now = Date.now(), retire = true): Summary[] {
    this.prune(now);
    const pending = this.byAccount.get(accountId);
    if (!pending || pending.size === 0) return rows;
    let changed = false;
    const out = rows.map((row) => {
      const list = pending.get(String(row.id));
      if (!list) return row;
      let next = row;
      const kept: Pending[] = [];
      for (const p of list) {
        if (p.count !== undefined && countOf(row) !== p.count) continue;
        if (shows(row, p.action)) {
          if (!retire) kept.push(p);
          continue;
        }
        kept.push(p);
        next = rowAfterAction(next, p.action, sourceLabelId);
      }
      if (kept.length > 0) pending.set(String(row.id), kept);
      else pending.delete(String(row.id));
      if (next !== row) changed = true;
      return next;
    });
    return changed ? out : rows;
  }
}
