import { expect, test } from "nsh/test";
import {
  attachmentRequest,
  clientFor,
  composeRpc,
  defaultHost,
  draftRequest,
  loadRegistry,
  setAccountsSource,
  setComposeRpc,
  type Alias,
  type ComposeRpc,
} from "./host";

test("each provider saves a draft with its own method and parameters", () => {
  const payload = { raw: "UkFX", draftId: "d", threadId: "t", attachments: [{ path: "/p" }] };
  expect(draftRequest("imap", payload)).toEqual({ method: "imap.saveDraft", params: { raw: "UkFX", draftId: "d" } });
  expect(draftRequest("outlook", payload).method).toBe("imap.saveDraft");
  expect(draftRequest("m365", payload)).toEqual({ method: "m365.saveDraft", params: { raw: "UkFX", draftId: "d" } });
  expect(draftRequest("hey", payload)).toEqual({
    method: "hey.saveDraft",
    params: { raw: "UkFX", threadId: "t", attachments: [{ path: "/p" }], draftId: "d" },
  });
  expect(draftRequest("jmap", payload)).toEqual({ method: "jmap.saveDraft", params: payload });
  expect(draftRequest("gmail", payload)).toEqual({ method: "gmail.updateDraft", params: { raw: "UkFX", threadId: "t", id: "d" } });
  expect(draftRequest("", { raw: "UkFX" })).toEqual({ method: "gmail.saveDraft", params: { raw: "UkFX" } });
});

test("part reads go to the provider that holds the message", () => {
  expect(attachmentRequest("imap", "m", "a")).toEqual({ method: "imap.attachment", params: { messageId: "m", attachmentId: "a" } });
  expect(attachmentRequest("jmap", "m", "a")).toEqual({ method: "jmap.attachment", params: { attachmentId: "a" } });
  expect(attachmentRequest("hey", "m", "a")).toBe(null);
  expect(clientFor("OUTLOOK")).toBe("imap");
});

const sendAsAliases: Alias[] = [
  { email: "me@example.org", displayName: "Me", isPrimary: true, isDefault: true },
  { email: "sales@example.org", displayName: "Sales", isPrimary: false, isDefault: false },
];

function gmailRpc(sendAs: (accountId: string) => unknown): ComposeRpc {
  return {
    async call<T = any>(method: string, params: object = {}): Promise<T> {
      if (method === "accounts.read") return { registry: { accounts: [] } } as T;
      if (method === "gmail.sendAs") {
        const accountId = (params as { accountId?: string }).accountId ?? "";
        return (await sendAs(accountId)) as T;
      }
      if (method === "account.identities") {
        const { mailboxes = [] } = params as {
          mailboxes?: { id: string; label: string; aliases: Alias[] }[];
        };
        return {
          identities: mailboxes.flatMap((mailbox) => mailbox.aliases.map((alias) => ({
            accountId: mailbox.id,
            email: alias.email,
            displayName: alias.displayName,
            label: mailbox.label,
          }))),
        } as T;
      }
      throw new Error("Unexpected RPC " + method);
    },
    on: () => () => {},
  };
}

function useTestGmailAccount() {
  const previousRpc = composeRpc();
  const previousAccounts = setAccountsSource(() => [
    { id: "me@example.org", email: "me@example.org", provider: "gmail", label: "Work" },
  ]);
  return { previousRpc, previousAccounts };
}

function restoreCompose(previousRpc: ComposeRpc, previousAccounts: ReturnType<typeof setAccountsSource>) {
  const resetRegistry = loadRegistry(true);
  setComposeRpc(previousRpc);
  setAccountsSource(previousAccounts);
  return resetRegistry;
}

test("Gmail compose identities include live send-as aliases", async () => {
  const { previousRpc, previousAccounts } = useTestGmailAccount();
  setComposeRpc(gmailRpc((accountId) => {
    if (accountId !== "me@example.org") throw new Error("Unexpected account " + accountId);
    return sendAsAliases;
  }));

  try {
    await loadRegistry(true);
    const identities = await defaultHost.identities();
    expect(identities.map((row) => row.email)).toEqual(["me@example.org", "sales@example.org"]);
    expect(defaultHost.aliasesFor("me@example.org").map((row) => row.email)).toEqual(["me@example.org", "sales@example.org"]);
  } finally {
    await restoreCompose(previousRpc, previousAccounts);
  }
});

test("a mailbox's identity refresh does not wait for another Gmail mailbox", async () => {
  const previousRpc = composeRpc();
  const previousAccounts = setAccountsSource(() => [
    { id: "fast@example.org", email: "fast@example.org", provider: "gmail", label: "Fast" },
    { id: "slow@example.org", email: "slow@example.org", provider: "gmail", label: "Slow" },
  ]);
  const requested: string[] = [];
  setComposeRpc(gmailRpc((accountId) => {
    requested.push(accountId);
    if (accountId !== "fast@example.org" && accountId !== "slow@example.org") throw new Error("Unexpected mailbox refresh " + accountId);
    return [{ email: accountId, isPrimary: true }];
  }));

  try {
    await loadRegistry(true);
    const rows = await defaultHost.identities("fast@example.org");
    expect(requested).toEqual(["fast@example.org"]);
    expect(rows.map((row) => row.accountId)).toEqual(["fast@example.org"]);
    requested.length = 0;
    const otherRows = await defaultHost.identities(undefined, "fast@example.org");
    expect(requested).toEqual(["slow@example.org"]);
    expect(otherRows.map((row) => row.accountId)).toEqual(["slow@example.org"]);
  } finally {
    await loadRegistry(true);
    setComposeRpc(previousRpc);
    setAccountsSource(previousAccounts);
  }
});


test("Gmail keeps the last successful aliases while a refresh is pending or fails", async () => {
  const { previousRpc, previousAccounts } = useTestGmailAccount();
  let failAliasRequest = false;
  const pending = { rejectAliasRequest: null as (() => void) | null };
  setComposeRpc(gmailRpc((accountId) => {
    if (accountId !== "me@example.org") throw new Error("Unexpected account " + accountId);
    if (failAliasRequest) {
      return new Promise<never>((_, reject) => {
        pending.rejectAliasRequest = () => reject(new Error("temporary API failure"));
      });
    }
    return sendAsAliases;
  }));

  try {
    await loadRegistry(true);
    await defaultHost.identities();
    failAliasRequest = true;
    const refreshing = defaultHost.identities();
    for (let i = 0; i < 20 && pending.rejectAliasRequest === null; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(defaultHost.aliasesFor("me@example.org").map((row) => row.email)).toEqual(["me@example.org", "sales@example.org"]);
    pending.rejectAliasRequest?.();
    await refreshing;
    expect(defaultHost.aliasesFor("me@example.org").map((row) => row.email)).toEqual(["me@example.org", "sales@example.org"]);
  } finally {
    await loadRegistry(true);
    setComposeRpc(previousRpc);
    setAccountsSource(previousAccounts);
  }
});
