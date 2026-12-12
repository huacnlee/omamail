// The From address is always set when a mailbox can send, however the draft
// started and whenever the mailboxes and their send-as rows arrive; Send is
// held, with words that say why, while none can. Synthetic mailboxes only.
import { expect, test } from "nsh/test";
import { assertGuarded, openGuarded } from "../../testing/previewGuard";

async function start() {
  const { app, guard } = await openGuarded("./fixtures/FromApp.tsx", { width: 1100, height: 800, platform: "linux" });
  await app.waitFor("id:probe");
  return { app, guard };
}

function probe(app: any): string {
  return (app.texts() as string[]).find((t) => t.startsWith("from=")) ?? "";
}

async function expectProbe(app: any, part: string) {
  const end = Date.now() + 2000;
  while (!probe(app).includes(part)) {
    if (Date.now() > end) throw new Error(`expected "${part}" in "${probe(app)}"`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Both mailboxes listed and read, Sam's open: the active one is not the first. */
async function ready(app: any) {
  await app.press("id:load-accounts");
  await app.press("id:activate-sam");
}

test("a new message takes the active mailbox's own address, not the first mailbox's", async () => {
  const { app, guard } = await start();
  await ready(app);
  await app.press("id:new");
  await expectProbe(app, "from=sam@example.org acct=imap:sam@example.org send=true");
  expect(app.shows("Choose a From address")).toBe(false);
  assertGuarded(guard);
});

test("the header's bare overlay still gets a draft with From", async () => {
  const { app, guard } = await start();
  await ready(app);
  await app.press("id:bare-overlay");
  await expectProbe(app, "from=sam@example.org acct=imap:sam@example.org send=true");
  assertGuarded(guard);
});

test("mailboxes that arrive after the draft opened fill From; until then Send says why", async () => {
  const { app, guard } = await start();
  await app.press("id:new");
  await expectProbe(app, "from= acct= send=false reason=Add a mailbox to send from");
  expect(app.shows("Send is off: Add a mailbox to send from")).toBe(true);
  await app.press("id:load-accounts");
  // No mailbox open (the unified view): the first one, as a new message there.
  await expectProbe(app, "from=jane@example.com acct=jane@example.com send=true reason=");
  assertGuarded(guard);
});

test("send-as rows that arrive late fill From when the registry has no aliases", async () => {
  const { app, guard } = await start();
  await app.press("id:hold-identities");
  // Mailboxes listed, but not the registry's aliases: only the send-as rows can say.
  await app.press("id:list-accounts");
  await app.press("id:new");
  await expectProbe(app, "from= acct=jane@example.com send=false reason=Loading sender addresses");
  expect(app.shows("Send is off: Loading sender addresses")).toBe(true);
  await app.press("id:release-identities");
  await expectProbe(app, "from=jane@example.com acct=jane@example.com send=true");
  assertGuarded(guard);
});

test("a reply waits for Gmail aliases before choosing the sender", async () => {
  const { app, guard } = await start();
  await app.press("id:load-accounts");
  await app.press("id:activate-jane");
  await app.press("id:hold-gmail-aliases");
  await app.press("id:reply-gmail");
  await expectProbe(app, "from=jane@example.com acct=jane@example.com");
  await app.press("id:release-gmail-aliases");
  await expectProbe(app, "from=sales@example.org acct=jane@example.com send=true");
  assertGuarded(guard);
});

test("typing in a reply while aliases load keeps its recipients, subject and body", async () => {
  const { app, guard } = await start();
  await app.press("id:load-accounts");
  await app.press("id:activate-jane");
  await app.press("id:hold-gmail-aliases");
  await app.press("id:reply-gmail");
  await app.type("id:compose-subject", " changed");
  await app.type("id:compose-body", " I typed this");
  await expectProbe(app, "subject=Sales plans changed");
  await app.press("id:release-gmail-aliases");
  await expectProbe(app, "subject=Sales plans changed");
  await expectProbe(app, "body= I typed this");
  await expectProbe(app, "to=ann@example.net");
  assertGuarded(guard);
});

test("Send stays unavailable until the current mailbox's From list is ready", async () => {
  const { app, guard } = await start();
  await app.press("id:load-accounts");
  await app.press("id:activate-jane");
  await app.press("id:hold-gmail-aliases");
  await app.press("id:new");
  await app.type("id:compose-to", "ann@example.net");
  await app.type("id:compose-body", "A message that could otherwise send");
  await expectProbe(app, "send=false reason=Loading sender addresses");
  await app.press("id:send-now");
  await expectProbe(app, "queued=0 pending=0");
  await app.press("id:release-gmail-aliases");
  await expectProbe(app, "send=true");
  await expectProbe(app, "from=jane@example.com");
  await expectProbe(app, "queued=0 pending=0");
  assertGuarded(guard);
});

async function checkReplyAfterGmailReconnect(failFromList: boolean) {
  const { app, guard } = await start();
  await app.press("id:load-accounts");
  await app.press("id:activate-jane");
  await app.press("id:hold-gmail-aliases");
  await app.press("id:reply-all-gmail");
  await expectProbe(app, "send=false reason=Loading sender addresses");
  await expectProbe(app, "cc=sales@example.org");
  if (failFromList) await app.press("id:fail-gmail-identities");
  await app.press("id:reconnect-gmail");
  await app.press("id:release-gmail-aliases");
  await expectProbe(app, "send=false reason=Loading sender addresses");
  await app.press("id:send-now");
  await expectProbe(app, "queued=0 pending=0");
  await app.press("id:release-gmail-aliases");
  await expectProbe(app, "from=sales@example.org acct=jane@example.com send=true");
  await expectProbe(app, "to=ann@example.net,  cc=bob@example.net");
  assertGuarded(guard);
}

test("reconnecting Gmail keeps an open reply blocked until From and Cc are refreshed", async () => {
  await checkReplyAfterGmailReconnect(false);
});

test("a Gmail reply uses discovered aliases even if rebuilding the From list fails", async () => {
  await checkReplyAfterGmailReconnect(true);
});

test("reply-all drops the sender's alias from Cc when Gmail aliases arrive", async () => {
  const { app, guard } = await start();
  await app.press("id:load-accounts");
  await app.press("id:activate-jane");
  await app.press("id:hold-gmail-aliases");
  await app.press("id:reply-all-gmail");
  await app.press("id:release-gmail-aliases");
  await expectProbe(app, "to=ann@example.net,  cc=bob@example.net");
  assertGuarded(guard);
});

test("editing To while aliases load preserves the paired reply-all recipient fields", async () => {
  const { app, guard } = await start();
  await app.press("id:load-accounts");
  await app.press("id:activate-jane");
  await app.press("id:hold-gmail-aliases");
  await app.press("id:reply-all-gmail");
  await app.type("id:compose-to", " carol@example.net");
  await app.press("id:release-gmail-aliases");
  await expectProbe(app, "to=ann@example.net");
  await expectProbe(app, "carol@example.net");
  await expectProbe(app, "cc=sales@example.org");
  await expectProbe(app, "bob@example.net");
  assertGuarded(guard);
});

test("a reply to the sender's alias recognizes an outgoing message after refresh", async () => {
  const { app, guard } = await start();
  await app.press("id:load-accounts");
  await app.press("id:activate-jane");
  await app.press("id:hold-gmail-aliases");
  await app.press("id:reply-outgoing-gmail");
  await app.press("id:release-gmail-aliases");
  await expectProbe(app, "from=sales@example.org");
  await expectProbe(app, "to=ann@example.net,  cc= subject=");
  assertGuarded(guard);
});

test("a reply sends as the alias the original reached", async () => {
  const { app, guard } = await start();
  await ready(app);
  await app.press("id:reply");
  await expectProbe(app, "from=team@example.org acct=imap:sam@example.org send=true");
  assertGuarded(guard);
});

test("reply all and forward keep the owning mailbox's address", async () => {
  const { app, guard } = await start();
  await ready(app);
  await app.press("id:reply-all");
  await expectProbe(app, "from=team@example.org acct=imap:sam@example.org");
  const second = await start();
  await ready(second.app);
  await second.app.press("id:forward");
  // A forward reached nobody in particular: the mailbox's primary address.
  await expectProbe(second.app, "from=sam@example.org acct=imap:sam@example.org send=true");
  assertGuarded(guard);
  assertGuarded(second.guard);
});

test("a reopened draft keeps the From it was saved with, and one saved without gets the default", async () => {
  const { app, guard } = await start();
  await ready(app);
  await app.press("id:reopen-draft");
  await expectProbe(app, "from=team@example.org acct=imap:sam@example.org");
  const second = await start();
  await ready(second.app);
  await second.app.press("id:reopen-draft-nofrom");
  await expectProbe(second.app, "from=sam@example.org acct=imap:sam@example.org");
  assertGuarded(guard);
  assertGuarded(second.guard);
});

test("a mailto: link opens with the active mailbox's address", async () => {
  const { app, guard } = await start();
  await ready(app);
  await app.press("id:mailto");
  await expectProbe(app, "from=sam@example.org acct=imap:sam@example.org send=true");
  assertGuarded(guard);
});

test("an address the user chose is not replaced when the lists change", async () => {
  const { app, guard } = await start();
  await ready(app);
  await app.press("id:new");
  await expectProbe(app, "from=sam@example.org");
  await app.press("id:compose-from");
  await app.press("text:team@example.org · Team");
  await expectProbe(app, "from=team@example.org");
  await app.press("id:load-accounts");
  await expectProbe(app, "from=team@example.org");
  assertGuarded(guard);
});

async function saveReplyDuringDiscovery(reconnect: boolean) {
  const { app, guard } = await start();
  await app.press("id:load-accounts");
  await app.press("id:activate-jane");
  await app.press("id:hold-gmail-aliases");
  await app.press("id:reply-all-gmail");
  await expectProbe(app, "cc=sales@example.org");
  await app.type("id:compose-body", "Lunch");
  await app.press("id:compose-back");
  await app.press("id:compose-exit-save");
  await expectProbe(app, "saved=none");
  if (reconnect) await app.press("id:reconnect-gmail");
  await app.press("id:release-gmail-aliases");
  if (reconnect) {
    await expectProbe(app, "send=false reason=Loading sender addresses");
    await app.press("id:release-gmail-aliases");
    await expectProbe(app, "to=ann@example.net,  cc=bob@example.net");
    await app.press("id:compose-back");
    await app.press("id:compose-exit-save");
  }
  await expectProbe(app, "saved=jane@example.com|sales@example.org|ann@example.net|bob@example.net|Lunch");
  assertGuarded(guard);
}

test("saving Reply All during Gmail discovery uses the resolved route in the provider draft", async () => {
  await saveReplyDuringDiscovery(false);
});

test("a detached reply recovered after reconnect resolves its route before retrying Save", async () => {
  await saveReplyDuringDiscovery(true);
});
