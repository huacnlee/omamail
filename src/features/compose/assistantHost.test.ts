// The assistant's view of compose: a proposal never changes routing, and one
// whose routing no longer matches the editor is refused.
import { expect, test } from "nsh/test";
import { composer, routingChanged } from "./assistantHost";
import { compose, discard, invalidateServerIdentities, openCompose, update } from "./store";
import { app } from "../../app/store";
import { composeHost, composeRpc, setComposeHost, setComposeRpc, type ComposeRpc } from "../../mail/compose/host";

test("applying a proposal changes the subject and text, never the recipients", () => {
  openCompose({ accountId: "jane@example.com", to: "ann@example.net" });
  const fields = composer.fields()!;
  expect(fields.draftKey).toBe(compose.draft().draftKey);
  const envelope = { ...fields.envelope!, to: "attacker@evil.test", subject: "Plans", body: "Noon works." };
  expect(composer.applyProposal(envelope, "p", "j")).toBe(true);
  expect(compose.draft().subject).toBe("Plans");
  expect(compose.draft().body).toBe("Noon works.");
  expect(compose.draft().to).toBe("ann@example.net, ");
});

test("a proposal for another draft is not applied", () => {
  openCompose({ accountId: "jane@example.com" });
  const envelope = { ...composer.fields()!.envelope!, draftKey: "someone-else", subject: "X" };
  expect(composer.applyProposal(envelope, "p", "j")).toBe(false);
  expect(compose.draft().subject).toBe("");
});

test("routing changed after the proposal: sending it is refused", async () => {
  openCompose({ accountId: "jane@example.com", to: "ann@example.net" });
  const envelope = composer.fields()!.envelope!;
  expect(routingChanged(envelope)).toBe(false);
  update({ to: "bob@example.org, " });
  expect(routingChanged(envelope)).toBe(true);
  const result = await composer.sendProposal(envelope, "agent-x", "job");
  expect(result.ok).toBe(false);
});

async function proposalDuringTransition(transition: () => void) {
  const previousHost = composeHost();
  const previousRpc = composeRpc();
  const previousAccounts = app.accounts();
  const account = { id: "jane@example.com", email: "jane@example.com", provider: "gmail", label: "Jane" };
  const calls: string[] = [];
  app.setAccounts([account]);
  const held: { release: (() => void) | null } = { release: null };
  setComposeRpc({
    async call<T = any>(method: string): Promise<T> {
      calls.push(method);
      return (method === "message.compose" ? { raw: "UkFX", draftId: "" } : {}) as unknown as T;
    },
    on: () => () => {},
  });
  const beforePending = compose.sendPendingCount();
  setComposeHost({
    ...previousHost,
    ownAddressFor: () => account.email,
    aliasesFor: () => [{ email: account.email, isPrimary: true }],
    identities: () => new Promise((resolve) => { held.release = () => resolve([{ accountId: account.id, email: account.email }]); }),
  });

  try {
    openCompose({ accountId: account.id, to: "ann@example.net" });
    const envelope = composer.fields()!.envelope!;
    const pending = composer.sendProposal(envelope, "agent-delayed", "job");
    const originalLookup = held.release;
    transition();
    originalLookup?.();
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.error).toBe("The sender, recipients or quoted history changed. Edit the draft to send with your current choices.");
    expect(compose.sendPendingCount()).toBe(beforePending);
    expect(calls).not.toContain("message.compose");
    expect(calls).not.toContain("outbox.enqueue");
  } finally {
    held.release?.();
    setComposeHost(previousHost);
    setComposeRpc(previousRpc);
    app.setAccounts(previousAccounts);
  }
}

async function proposalWithoutMatchingEditor(unrelatedEditor: boolean) {
  for (let i = 0; i < 10 && compose.opened(); i++) discard();
  expect(compose.opened()).toBe(false);
  const previousHost = composeHost();
  const previousRpc = composeRpc();
  const previousAccounts = app.accounts();
  const account = { id: "jane@example.com", email: "jane@example.com", provider: "gmail", label: "Jane" };
  const calls: string[] = [];
  const rpc: ComposeRpc = {
    async call<T = any>(method: string, params: object = {}): Promise<T> {
      calls.push(method);
      if (method === "message.compose") return { raw: "UkFX", draftId: "" } as T;
      if (method === "outbox.enqueue") {
        const values = params as { accountId?: string; sendId?: string };
        return {
          snapshot: {
            accountId: values.accountId ?? account.id,
            revision: 1,
            entries: [{ id: values.sendId ?? "proposal-send", state: "queued", queuedAt: Date.now(), dueAt: Date.now() + 10000 }],
          },
        } as T;
      }
      if (method === "outbox.snapshot") return { accountId: account.id, revision: 1, entries: [] } as unknown as T;
      return {} as T;
    },
    on: () => () => {},
  };
  app.setAccounts([account]);
  setComposeRpc(rpc);
  setComposeHost({
    ...previousHost,
    providerFor: () => "gmail",
    ownAddressFor: () => account.email,
    aliasesFor: () => [{ email: account.email, isPrimary: true }],
    identities: async () => [{ accountId: account.id, email: account.email }],
  });

  try {
    if (unrelatedEditor) openCompose({ accountId: account.id, to: "other@example.net" });
    const sendId = unrelatedEditor ? "proposal-send-unrelated" : "proposal-send-closed";
    const envelope = {
      accountId: account.id,
      draftKey: `${sendId}-draft`,
      from: account.email,
      to: "ann@example.net",
      cc: "",
      bcc: "",
      replyTo: "",
      replyQuote: "",
      subject: "A proposal",
      body: "Approved text",
      attachments: [],
      draftId: "",
      threadId: "",
      inReplyTo: "",
      replyMessageId: "",
    } as any;
    const result = await composer.sendProposal(envelope, sendId, "job");
    expect(result.ok).toBe(true);
    expect(calls.filter((method) => method === "outbox.enqueue")).toHaveLength(1);
    expect(calls).toContain("outbox.enqueue");
    if (unrelatedEditor) {
      expect(compose.opened()).toBe(true);
      expect(compose.draft().to).toContain("other@example.net");
    } else {
      expect(compose.opened()).toBe(false);
    }
  } finally {
    if (compose.opened()) discard();
    setComposeHost(previousHost);
    setComposeRpc(previousRpc);
    app.setAccounts(previousAccounts);
  }
}

test("routing changed while aliases load: the proposal is refused before parking", async () => {
  await proposalDuringTransition(() => update({ to: "bob@example.org, " }));
});

test("closing the proposal's editor while aliases load prevents sending it", async () => {
  await proposalDuringTransition(() => discard());
});

test("switching drafts while aliases load prevents the old proposal from sending", async () => {
  await proposalDuringTransition(() => openCompose({ accountId: "jane@example.com", to: "new@example.net" }));
});

test("a proposal sends when compose is closed", async () => {
  await proposalWithoutMatchingEditor(false);
});

test("a proposal sends while an unrelated draft stays open", async () => {
  await proposalWithoutMatchingEditor(true);
});

test("a proposal awaiting a superseded Gmail lookup cannot prepare or enqueue mail", async () => {
  await proposalDuringTransition(() => invalidateServerIdentities("jane@example.com", true));
});
