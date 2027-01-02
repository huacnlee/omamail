// Recipient and guest suggestions from local sources (contacts.suggest),
// Google Contacts for Gmail mailboxes (contacts.google), and read-only CardDAV
// address books on an IMAP mailbox's own server (contacts.dav).
//
// An IMAP mailbox's books are read only after the person asks for them from
// Settings -> Contacts (because doing so signs in to the IMAP host over HTTPS
// with the mailbox password). Once found, the backend keeps a private snapshot
// that is read without the network and refreshed at most every 30 minutes.
import { computed, signal, untracked } from "nsh";
import { app } from "../app/store";
import { composeRpc } from "./compose/host";
import * as CalendarAccounts from "./calendar/accounts";
import * as Recipients from "./compose/recipients";
import type { Contact } from "./compose/recipients";

export const MAX_AGE_MS = 30 * 60 * 1000;
const LOCAL_MIN_AGE_MS = 60 * 1000;

export interface AddressBookSummary {
  name: string;
  contacts: number;
}

export interface MailboxBooksState {
  state: "off" | "loading" | "on";
  books: AddressBookSummary[];
  contacts: Contact[];
  fetchedAt: number;
  refreshing: boolean;
  error: string;
}

export interface ContactSourceRow {
  id: string;
  email?: string;
  state?: "off" | "loading" | "on";
  books?: AddressBookSummary[];
  fetchedAt?: number;
  refreshing?: boolean;
  error?: string;
  count: number;
  host?: string;
}

type RpcCall = (method: string, params?: Record<string, unknown>) => Promise<any>;
type AccountsProvider = () => ReadonlyArray<{ id: string; email?: string; provider?: string; imapHost?: string }>;

export function createContactBook(
  rpc: RpcCall = (method, params) => composeRpc().call(method, params),
  getAccounts: AccountsProvider = () => app.accounts(),
) {
  const local = signal<Contact[]>([]);
  // An account with no answer yet has no rows; nshs skips an `Array.isArray` its types call settled.
  const google = signal<Record<string, Contact[] | undefined>>({});
  const mailbox = signal<Record<string, MailboxBooksState>>({});
  const contacts = signal<Contact[]>([]);
  const loading = signal(false);

  let localAt = 0;
  let fetched: Record<string, number> = {};
  let owedForgets: string[] = [];
  let forgetEpoch: Record<string, number> = {};

  function davHostFor(account: { provider?: string; email?: string; imapHost?: string } | null | undefined): string {
    if (!account || account.provider !== "imap") return "";
    return CalendarAccounts.davHost({
      provider: account.provider,
      email: account.email,
      imap: account.imapHost ? { imapHost: account.imapHost } : undefined,
    });
  }

  function canHaveBooks(account: { id?: string; provider?: string; email?: string; imapHost?: string } | null | undefined): boolean {
    return !!account && !!account.id && davHostFor(account) !== "";
  }

  function hasMailbox(accountId: string): boolean {
    return getAccounts().some((account) => account.id === accountId && canHaveBooks(account));
  }

  function merge() {
    const merged: unknown[] = [...untracked(local)];
    const g = untracked(google);
    const m = untracked(mailbox);
    for (const account of getAccounts()) {
      const rows = g[account.id];
      if ((account.provider === "gmail" || account.provider === "") && rows) {
        merged.push(...rows);
      }
      const books = m[account.id];
      if (canHaveBooks(account) && books && books.state === "on" && Array.isArray(books.contacts)) {
        merged.push(...books.contacts);
      }
    }
    contacts.set(Recipients.normalize(merged));
  }

  function setMailbox(accountId: string, value: MailboxBooksState) {
    mailbox.set({ ...untracked(mailbox), [accountId]: value });
    merge();
  }

  function emptyState(overrides: Partial<MailboxBooksState> = {}): MailboxBooksState {
    return {
      state: "off",
      books: [],
      contacts: [],
      fetchedAt: 0,
      refreshing: false,
      error: "",
      ...overrides,
    };
  }

  function errorCode(error: unknown): string {
    if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message || "");
    return String(error || "");
  }

  function applyBooks(accountId: string, result: any, error: unknown) {
    const code = error ? errorCode(error) : "";
    if (code === "contacts_server_changed") {
      setMailbox(accountId, emptyState({ state: "off", error: code }));
      return;
    }
    if (error || !result) {
      const previous = untracked(mailbox)[accountId] ?? emptyState();
      setMailbox(accountId, {
        ...previous,
        state: previous.state === "on" ? "on" : "off",
        refreshing: false,
        error: code || "contacts_unavailable",
      });
      return;
    }
    if (result.enabled !== true) {
      setMailbox(accountId, emptyState({ state: "off", error: String(result.error || "") }));
      return;
    }
    setMailbox(accountId, {
      state: "on",
      books: Array.isArray(result.books)
        ? result.books.map((b: any) => ({ name: String(b?.name || "Address book"), contacts: Number(b?.contacts) || 0 }))
        : [],
      contacts: Recipients.normalize(Array.isArray(result.contacts) ? result.contacts : []),
      fetchedAt: Number(result.fetchedAt) || 0,
      refreshing: false,
      error: String(result.error || ""),
    });
  }

  function flushForgets() {
    for (const id of [...owedForgets]) {
      void rpc("contacts.dav", { accountId: id, operation: "forget" }).then(
        () => {
          owedForgets = owedForgets.filter((value) => value !== id);
        },
        () => {},
      );
    }
  }

  function callRefresh(accountId: string, server?: string) {
    const previous = untracked(mailbox)[accountId] ?? emptyState();
    setMailbox(accountId, {
      ...previous,
      state: previous.state === "on" ? "on" : "loading",
      error: "",
      refreshing: true,
    });
    const epoch = forgetEpoch[accountId] || 0;
    const params: Record<string, unknown> = { accountId, operation: "refresh" };
    if (server) params.server = server;
    return rpc("contacts.dav", params).then(
      (result) => {
        if (!hasMailbox(accountId)) {
          mailboxRemoved(accountId);
          return;
        }
        if ((forgetEpoch[accountId] || 0) !== epoch) return;
        applyBooks(accountId, result, null);
      },
      (error) => {
        if (!hasMailbox(accountId)) {
          mailboxRemoved(accountId);
          return;
        }
        if ((forgetEpoch[accountId] || 0) !== epoch) return;
        applyBooks(accountId, null, error);
      },
    );
  }

  function refreshMailbox(accountId: string, force = false) {
    const key = "dav:" + accountId;
    if (!force && Date.now() - (fetched[key] || 0) < MAX_AGE_MS) return Promise.resolve();
    fetched = { ...fetched, [key]: Date.now() };
    const previous = untracked(mailbox)[accountId] ?? emptyState();
    setMailbox(accountId, { ...previous, refreshing: true });
    const epoch = forgetEpoch[accountId] || 0;
    return rpc("contacts.dav", { accountId, operation: "read" }).then(
      (result) => {
        if (!hasMailbox(accountId)) return;
        if ((forgetEpoch[accountId] || 0) !== epoch) return;
        applyBooks(accountId, result, null);
        if (!result || result.enabled !== true) return;
        if (Date.now() - (Number(result.fetchedAt) || 0) < MAX_AGE_MS) return;
        return callRefresh(accountId);
      },
      (error) => {
        if (!hasMailbox(accountId)) return;
        if ((forgetEpoch[accountId] || 0) !== epoch) return;
        applyBooks(accountId, null, error);
      },
    );
  }

  function findBooks(accountId: string): boolean {
    const state = untracked(mailbox)[accountId] ?? emptyState();
    if (state.state === "loading" || state.refreshing) return false;
    const account = getAccounts().find((item) => item.id === accountId);
    const server = davHostFor(account);
    if (server === "") return false;
    void callRefresh(accountId, server);
    return true;
  }

  function forgetBooks(accountId: string): boolean {
    forgetEpoch = { ...forgetEpoch, [accountId]: (forgetEpoch[accountId] || 0) + 1 };
    void rpc("contacts.dav", { accountId, operation: "forget" }).then(
      () => setMailbox(accountId, emptyState({ state: "off" })),
      () => {},
    );
    return true;
  }

  function mailboxRemoved(accountId: string) {
    const id = String(accountId || "");
    if (!id.startsWith("imap:") || hasMailbox(id)) return;
    const next = { ...untracked(mailbox) };
    delete next[id];
    mailbox.set(next);
    forgetEpoch = { ...forgetEpoch, [id]: (forgetEpoch[id] || 0) + 1 };
    const stamped = { ...fetched };
    delete stamped["dav:" + id];
    fetched = stamped;
    merge();
    if (!owedForgets.includes(id)) owedForgets = [...owedForgets, id];
    flushForgets();
  }

  function refresh() {
    flushForgets();
    const now = Date.now();
    if (now - localAt > LOCAL_MIN_AGE_MS) {
      localAt = now;
      loading.set(true);
      void rpc("contacts.suggest", {}).then(
        (rows) => {
          loading.set(false);
          const list = Array.isArray(rows) ? rows : Array.isArray(rows?.contacts) ? rows.contacts : [];
          local.set(Recipients.normalize(list));
          merge();
        },
        () => {
          loading.set(false);
        },
      );
    }
    for (const account of getAccounts()) {
      if (canHaveBooks(account)) {
        void refreshMailbox(account.id, false);
      }
      if (account.provider === "gmail" || account.provider === "") {
        const key = "google:" + account.id;
        if (now - (fetched[key] || 0) < MAX_AGE_MS) continue;
        fetched = { ...fetched, [key]: now };
        void rpc("contacts.google", { accountId: account.id }).then(
          (result) => {
            google.set({
              ...untracked(google),
              [account.id]: Recipients.normalize(Array.isArray(result?.contacts) ? result.contacts : []),
            });
            merge();
          },
          () => {},
        );
      }
    }
  }

  const sources = computed<ContactSourceRow[]>(() => {
    const values: ContactSourceRow[] = [{ id: "local", count: local().length }];
    const current = mailbox();
    for (const account of getAccounts()) {
      if (!canHaveBooks(account)) continue;
      const state = current[account.id] ?? emptyState();
      values.push({
        id: account.id,
        email: String(account.email || account.id),
        state: state.state,
        books: state.books,
        fetchedAt: state.fetchedAt,
        refreshing: state.refreshing,
        error: state.error,
        count: state.contacts.length,
        host: davHostFor(account),
      });
    }
    return values;
  });

  function resetForTests() {
    local.set([]);
    google.set({});
    mailbox.set({});
    contacts.set([]);
    loading.set(false);
    localAt = 0;
    fetched = {};
    owedForgets = [];
    forgetEpoch = {};
  }

  return {
    contacts: () => contacts(),
    loading: () => loading(),
    sources: () => sources(),
    refresh,
    refreshMailbox,
    findBooks,
    forgetBooks,
    mailboxRemoved,
    flushForgets,
    resetForTests,
  };
}

export const contactBook = createContactBook();
