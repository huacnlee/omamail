// A test entry for the From address: two synthetic mailboxes, the active one
// not first; mailboxes and send-as rows that can arrive after the draft
// opens; and a button for each way a draft starts. Synthetic backend only.
import "./syntheticBackend";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { app } from "../../../app/store";
import { setComposeHost, defaultHost, type Alias } from "../../../mail/compose/host";
import type { SendIdentity } from "../../../mail/compose/senders";
import { Button, Toaster } from "../../../ui";
import { compose, ComposeSurface, openCompose } from "..";
import { invalidateServerIdentities, send } from "../store";
import { syntheticOutbox } from "./syntheticBackend";
export { syntheticOutbox };

const JANE = { id: "jane@example.com", email: "jane@example.com", provider: "gmail", label: "Jane" };
const SAM = { id: "imap:sam@example.org", email: "sam@example.org", provider: "imap", label: "Sam" };
const SALES = { email: "sales@example.org", displayName: "Sales", isPrimary: false, isDefault: false };

const ALIASES: Record<string, Alias[]> = {
  [JANE.id]: [{ email: JANE.email, displayName: "Jane Doe", isPrimary: true }],
  [SAM.id]: [
    { email: SAM.email, displayName: "Sam Roe", isPrimary: true },
    { email: "team@example.org", displayName: "Team" },
  ],
};
const IDENTITIES: SendIdentity[] = [
  { accountId: JANE.id, email: JANE.email, displayName: "Jane Doe", isPrimary: true },
  { accountId: SAM.id, email: SAM.email, displayName: "Sam Roe", isPrimary: true },
  { accountId: SAM.id, email: "team@example.org", displayName: "Team" },
];

// Mailboxes known to the registry yet (aliases), and the send-as rows' answer.
const registryLoaded = signal(false);
let releaseIdentities: (() => void) | null = null;
const identitiesHeld = signal(false);
const gmailAliasesHeld = signal(false);
const failGmailIdentities = signal(false);
const gmailAliasLookups: (() => void)[] = [];

const savedRoute = signal("none");

setComposeHost({
  ...defaultHost,
  providerFor: (id) => (id === SAM.id ? "imap" : "gmail"),
  ownAddressFor: (id) => (registryLoaded() ? (id === SAM.id ? SAM.email : id === JANE.id ? JANE.email : "") : ""),
  aliasesFor: (id) => (registryLoaded() ? ALIASES[id] ?? [] : []),
  signatureFor: () => ({ text: "", html: "" }),
  identities: (accountId?: string, excludeAccountId?: string) => {
    const selected = IDENTITIES.filter((row) => (!accountId || row.accountId === accountId) && row.accountId !== excludeAccountId);
    if (identitiesHeld() && !excludeAccountId) return new Promise<SendIdentity[]>((resolve) => (releaseIdentities = () => resolve(selected)));
    if (gmailAliasesHeld() && accountId === JANE.id && !excludeAccountId) {
      const shouldFail = failGmailIdentities();
      return new Promise<SendIdentity[]>((resolve, reject) => {
        gmailAliasLookups.push(() => {
          if (!ALIASES[JANE.id]!.includes(SALES)) ALIASES[JANE.id] = [...ALIASES[JANE.id]!, SALES];
          if (shouldFail) reject(new Error("Could not build the From list"));
          else resolve([...selected, { accountId: JANE.id, ...SALES }]);
        });
      });
    }
    return Promise.resolve(selected);
  },
  async saveDraft(accountId, payload) {
    const { from, to, cc, body } = payload.fields;
    savedRoute.set([accountId, from, to, cc, body].join("|"));
    return {};
  },
  attachment: async () => "",
});

/** The mailboxes listed, and their registry entries (aliases) read. */
function loadAccounts() {
  registryLoaded.set(true);
  app.setAccounts([JANE, SAM]);
}

const gmailOriginal = {
  from: { name: "Ann Lee", email: "ann@example.net" },
  to: [SALES],
  cc: [{ email: "bob@example.net" }],
  subject: "Sales plans",
  messageId: "<gm1@example.net>",
  threadId: "gt1",
};

const gmailOutgoing = {
  from: SALES,
  to: [{ email: "ann@example.net" }],
  cc: [{ email: "bob@example.net" }],
  subject: "Sales plans",
  messageId: "<gm2@example.net>",
  threadId: "gt2",
};

const original = {
  from: { name: "Ann Lee", email: "ann@example.net" },
  to: [{ email: "team@example.org" }],
  cc: [{ email: "bob@example.net" }],
  subject: "Plans",
  messageId: "<m1@example.net>",
  threadId: "t1",
};

function Harness() {
  return (
    <View class="flex-1 bg-background gap-1">
      <Text testID="probe">{`from=${compose.draft().fromEmail} acct=${compose.draft().accountId} send=${compose.canSend()} reason=${compose.sendBlockedReason()} to=${compose.draft().to} cc=${compose.draft().cc} subject=${compose.draft().subject} body=${compose.draft().body} queued=${syntheticOutbox().length} pending=${compose.sendPendingCount()} saved=${savedRoute()}`}</Text>
      <View class="flex-row flex-wrap gap-1">
        <Button testID="load-accounts" label="Load accounts" onPress={loadAccounts} />
        <Button testID="list-accounts" label="List accounts only" onPress={() => app.setAccounts([JANE, SAM])} />
        <Button testID="activate-sam" label="Open Sam" onPress={() => app.openAccount(SAM.id)} />
        <Button testID="activate-jane" label="Open Jane" onPress={() => app.openAccount(JANE.id)} />
        <Button testID="hold-identities" label="Hold identities" onPress={() => identitiesHeld.set(true)} />
        <Button testID="release-identities" label="Release identities" onPress={() => releaseIdentities?.()} />
        <Button testID="hold-gmail-aliases" label="Hold Gmail aliases" onPress={() => gmailAliasesHeld.set(true)} />
        <Button testID="release-gmail-aliases" label="Release Gmail aliases" onPress={() => gmailAliasLookups.shift()?.()} />
        <Button testID="fail-gmail-identities" label="Fail the Gmail From list" onPress={() => failGmailIdentities.set(true)} />
        <Button testID="reconnect-gmail" label="Reconnect Gmail" onPress={() => invalidateServerIdentities(JANE.id, true)} />
        <Button testID="send-now" label="Send now" onPress={() => void send()} />
        <Button testID="new" label="New" onPress={() => openCompose()} />
        <Button testID="bare-overlay" label="Bare overlay" onPress={() => app.openOverlay("compose")} />
        <Button testID="reply" label="Reply" onPress={() => openCompose({ accountId: SAM.id, replyTo: { accountId: SAM.id, messageId: "m1", mode: "reply", summary: original, body: "Hi" } })} />
        <Button testID="reply-gmail" label="Reply from Gmail alias" onPress={() => openCompose({ accountId: JANE.id, replyTo: { accountId: JANE.id, messageId: "gm1", mode: "reply", summary: gmailOriginal, body: "Hi" } })} />
        <Button testID="reply-all-gmail" label="Reply all from Gmail alias" onPress={() => openCompose({ accountId: JANE.id, replyTo: { accountId: JANE.id, messageId: "gm1", mode: "replyAll", summary: gmailOriginal, body: "Hi" } })} />
        <Button testID="reply-outgoing-gmail" label="Reply to sent Gmail alias" onPress={() => openCompose({ accountId: JANE.id, replyTo: { accountId: JANE.id, messageId: "gm2", mode: "reply", summary: gmailOutgoing, body: "Hi" } })} />
        <Button testID="reply-all" label="Reply all" onPress={() => openCompose({ accountId: SAM.id, replyTo: { accountId: SAM.id, messageId: "m1", mode: "replyAll", summary: original, body: "Hi" } })} />
        <Button testID="forward" label="Forward" onPress={() => openCompose({ accountId: SAM.id, replyTo: { accountId: SAM.id, messageId: "m1", mode: "forward", summary: original, body: "Hi" } })} />
        <Button testID="reopen-draft" label="Reopen draft" onPress={() => openCompose({ accountId: SAM.id, draftId: "d9", from: "team@example.org", to: "ann@example.net", subject: "Saved", body: "Saved body" })} />
        <Button testID="reopen-draft-nofrom" label="Reopen draft without From" onPress={() => openCompose({ accountId: SAM.id, draftId: "d8", to: "ann@example.net", subject: "Saved", body: "Saved body" })} />
        <Button testID="mailto" label="Mailto" onPress={() => openCompose({ mailto: "mailto:ann@example.net?subject=Hello" })} />
      </View>
      <View class="flex-1">
        <If when={app.composing()}>
          <ComposeSurface />
        </If>
      </View>
      <Toaster />
    </View>
  );
}

mount(() => <Window id="main" title="Omamail">{() => <Harness />}</Window>);
