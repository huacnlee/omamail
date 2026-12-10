import { expect, test } from "nsh/test";
import { createContactBook } from "./contactsBook";
import { contactsDetail, contactsFailure } from "../features/settings/ContactsSettings";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("findBooks sends the named IMAP server, merges contacts, and skips loopback/iCloud hosts", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const accounts = [
    { id: "imap:me@example.org", email: "me@example.org", provider: "imap", imapHost: "mail.example.org" },
    { id: "imap:bridge@proton.me", email: "bridge@proton.me", provider: "imap", imapHost: "127.0.0.1" },
    { id: "imap:me@icloud.com", email: "me@icloud.com", provider: "imap", imapHost: "imap.mail.me.com" },
  ];
  const book = createContactBook(async (method, params = {}) => {
    calls.push({ method, params });
    if (method === "contacts.dav" && params.operation === "refresh") {
      return {
        enabled: true,
        books: [{ name: "Team", contacts: 2 }],
        contacts: [
          { name: "Ada Lovelace", email: "ada@example.org" },
          { name: "Grace Hopper", email: "grace@example.org" },
        ],
        fetchedAt: Date.now(),
      };
    }
    return { enabled: false };
  }, () => accounts);

  expect(book.sources().map((s) => s.id)).toEqual(["local", "imap:me@example.org"]);
  expect(book.findBooks("imap:bridge@proton.me")).toBe(false);
  expect(book.findBooks("imap:me@icloud.com")).toBe(false);
  expect(book.findBooks("imap:me@example.org")).toBe(true);
  await flush();

  expect(calls).toEqual([{
    method: "contacts.dav",
    params: { accountId: "imap:me@example.org", operation: "refresh", server: "mail.example.org" },
  }]);
  expect(book.contacts().map((c) => c.email)).toEqual(["ada@example.org", "grace@example.org"]);
  const row = book.sources()[1];
  expect(row.state).toBe("on");
  expect(row.count).toBe(2);
  expect(contactsDetail(row)).toBe("Team (2) · 2 addresses");
});

test("contacts_server_changed drops books and keeps the consent sentence beside the reason", async () => {
  const accounts = [
    { id: "imap:me@example.org", email: "me@example.org", provider: "imap", imapHost: "new.example.org" },
  ];
  const book = createContactBook(async (method, params = {}) => {
    if (method === "contacts.dav" && params.operation === "refresh") {
      throw new Error("contacts_server_changed");
    }
    return { enabled: false };
  }, () => accounts);

  book.findBooks("imap:me@example.org");
  await flush();

  const row = book.sources()[1];
  expect(row.state).toBe("off");
  expect(row.error).toBe("contacts_server_changed");
  const text = contactsDetail(row);
  expect(text).toContain(contactsFailure("contacts_server_changed"));
  expect(text).toContain("Find address books on new.example.org");
});

test("forgetBooks ignores a refresh already in flight, and mailboxRemoved forgets the snapshot", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let finishRefresh: ((value: any) => void) | null = null;
  let accounts = [
    { id: "imap:me@example.org", email: "me@example.org", provider: "imap", imapHost: "mail.example.org" },
  ];
  const book = createContactBook((method, params = {}) => {
    calls.push({ method, params });
    if (method === "contacts.dav" && params.operation === "refresh") {
      return new Promise((resolve) => { finishRefresh = resolve; });
    }
    return Promise.resolve({ ok: true });
  }, () => accounts);

  book.findBooks("imap:me@example.org");
  book.forgetBooks("imap:me@example.org");
  await flush();
  finishRefresh!({
    enabled: true,
    books: [{ name: "Team", contacts: 1 }],
    contacts: [{ name: "Ada", email: "ada@example.org" }],
    fetchedAt: Date.now(),
  });
  await flush();

  expect(book.sources()[1].state).toBe("off");
  expect(book.contacts().length).toBe(0);

  accounts = [];
  book.mailboxRemoved("imap:me@example.org");
  await flush();
  const forgets = calls.filter((c) => c.method === "contacts.dav" && c.params.operation === "forget");
  expect(forgets.length).toBe(2);
});
