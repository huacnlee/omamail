// A refresh can list a message just filed, even after the server accepted the
// move. Keep it out of the list it left, including that list's cached preview.
// Other folders (especially the destination) must still show the same id.
import type { Summary } from "./listModel";
import { MAX_AGE } from "./pendingFlags";

export interface Removal {
  account: string;
  query: string;
  /** A conversation with another member count may have a new reply. */
  ids: Map<string, number | undefined>;
  accepted?: number;
}

export class PendingRemovals {
  private changes = new Set<Removal>();

  add(account: string, query: string, rows: Summary[]): Removal {
    const change = { account, query, ids: new Map(rows.map((row) => [row.sourceId || row.id, row.thread?.count])) };
    this.changes.add(change);
    return change;
  }

  settle(change: Removal, failed: readonly string[], now = Date.now()) {
    for (const id of failed) change.ids.delete(id);
    if (!change.ids.size) this.changes.delete(change);
    change.accepted = now;
  }

  /** End earlier removals for `ids` in `account`, in every query. */
  clear(account: string, ids: readonly string[]) {
    if (!this.changes.size || !ids.length) return;
    for (const change of this.changes) {
      if (change.account !== account) continue;
      for (const id of ids) change.ids.delete(id);
      if (!change.ids.size) this.changes.delete(change);
    }
  }

  /** Only a complete listing requested after the move can confirm an absence.
   * A preview, an incomplete result or a single page passes no request time. */
  apply(account: string, query: string, rows: Summary[], asked?: number, now = Date.now()): Summary[] {
    if (!this.changes.size) return rows;
    const listed = new Map(rows.map((row) => [row.id, row]));
    const hidden = new Set<string>();
    for (const change of this.changes) {
      const { ids, accepted } = change;
      if (accepted !== undefined && now - accepted > MAX_AGE) {
        this.changes.delete(change);
        continue;
      }
      if (account !== change.account || query !== change.query) continue;
      const confirms = asked !== undefined && accepted !== undefined && asked >= accepted;
      for (const [id, count] of ids) {
        const row = listed.get(id);
        if (!row) {
          if (confirms) ids.delete(id);
        } else if (row.thread?.count === count) hidden.add(id);
        else ids.delete(id);
      }
      if (!ids.size) this.changes.delete(change);
    }
    return hidden.size ? rows.filter((row) => !hidden.has(row.id)) : rows;
  }
}
