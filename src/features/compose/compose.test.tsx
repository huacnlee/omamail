// Compose on a stand-in backend: the send checks, the draft going to the
// outbox of the mailbox it belongs to, undo, leaving with Save draft, and
// recovery. Ports of tst_compose_send.qml, tst_send_queue.qml,
// tst_compose_recovery.qml and tst_mailto.qml where they apply.
import { expect, open, test } from "nsh/test";

type Call = { method: string; params: any };

const ACCOUNTS = [
  { id: "jane@example.com", email: "jane@example.com", provider: "gmail", label: "Jane", senderName: "Jane Doe" },
  { id: "imap:sam@example.org", email: "sam@example.org", provider: "imap", label: "Sam" },
  { id: "m365:work@example.org", email: "work@example.org", provider: "m365", label: "Work" },
];

function backend(calls: Call[], recovery: { record: any } = { record: { version: 1, active: false } }, enqueueState = "queued", replyError = "") {
  let revision = 1;
  const entries: any[] = [];
  return {
    "omamail-native": {
      "Backend.request": (method: string, params: any): any => {
        calls.push({ method, params });
        if (method === "accounts.read") return { result: { revision: "r1", registry: { version: 1, accounts: ACCOUNTS, activeId: "jane@example.com" } } };
        if (method === "gmail.sendAs") return { result: [{ email: "jane@example.com", displayName: "", isPrimary: true }] };
        if (method === "account.identities") return { result: { identities: [] } };
        if (method === "message.composeText") return { result: { body: "\n\n-- \nJane", quote: "", replySubject: "" } };
        if (method === "message.compose") return { result: { raw: "UkFX", draftId: params.fields.draftId || "" } };
        if (method === "compose.recoveryRead") return { result: { revision: String(revision), record: recovery.record } };
        if (method === "compose.recoverySave") {
          recovery.record = params.record;
          revision += 1;
          return { result: { revision: String(revision), record: params.record } };
        }
        if (method === "outbox.enqueue") {
          const entry = { id: params.sendId, state: enqueueState, queuedAt: Date.now(), dueAt: Date.now() + 10_000 };
          entries.push(entry);
          return { result: { snapshot: { accountId: params.accountId, entries: [entry] } } };
        }
        if (method === "outbox.undo") return { result: { snapshot: { accountId: params.accountId, entries: [{ id: params.sendId, state: "cancelled" }] }, id: params.sendId } };
        if (method === "outbox.snapshot") return { result: { accountId: params.accountId, entries: [] } };
        if (method === "attachment.read" && params.path === "/tmp/retry.txt" && named(calls, method).length === 1)
          return { error: { code: -32000, message: "attachment_unreadable" } };
        if (method === "attachment.read") return { result: { ok: true, filename: "notes.txt", path: params.path, data: "bm90ZXM=", size: 5 } };
        if (method === "contacts.suggest") return { result: [{ name: "Ann Lee", email: "ann@example.net" }] };
        if (method === "gmail.saveDraft" || method === "gmail.updateDraft") return { result: { id: "d1" } };
        if (method === "m365.createReply" && replyError) return { error: { code: -32000, message: replyError } };
        if (method === "m365.createReply" || method === "m365.saveDraft") return { result: { saved: true, id: "draft", warning: "" } };
        return { result: null };
      },
      "Backend.nextEvent": () => null,
      "Backend.shutdown": () => undefined,
      "Backend.os": () => "linux",
      "Backend.readConfig": () => null,
      "Backend.writeConfig": () => undefined,
    },
  };
}

async function start(recovery?: { record: any }, enqueueState = "queued") {
  const calls: Call[] = [];
  const app = await open("./fixtures/ComposeApp.tsx", { modules: backend(calls, recovery, enqueueState), width: 1000, height: 760, platform: "linux" });
  await app.waitFor("id:new-message");
  return { app, calls };
}

function named(calls: Call[], method: string) {
  return calls.filter((c) => c.method === method);
}

test("Send refuses a draft without a recipient", async () => {
  const { app, calls } = await start();
  await app.press("id:new-message");
  await app.waitFor("id:compose");
  await app.type("id:compose-body", "Hello there");
  await app.press("id:compose-send");
  await app.waitFor("Add a recipient first");
  expect(named(calls, "outbox.enqueue").length).toBe(0);
});

test("A new message puts the keyboard in To", async () => {
  const { app } = await start();
  await app.press("id:new-message");
  await app.waitFor("id:compose");
  for (const key of ["q", "z", "x", "j"]) await app.keyboard.press(key);
  await app.waitFor("qzxj", { timeout: 2000 });
});

test("Send queues the draft in its own mailbox's outbox, with the undo window", async () => {
  const { app, calls } = await start();
  await app.press("id:new-message");
  await app.waitFor("id:compose");
  await app.type("id:compose-to", "ann@example.net,");
  await app.type("id:compose-subject", "Plans");
  await app.type("id:compose-body", "See you at noon");
  await app.press("id:compose-send");
  await app.waitFor("Undo", { timeout: 3000 });
  const composed = named(calls, "message.compose");
  expect(composed.length).toBe(1);
  expect(composed[0]!.params.fields.to).toBe("ann@example.net");
  expect(composed[0]!.params.fields.from).toBe("jane@example.com");
  expect(composed[0]!.params.fields.fromName).toBe("Jane Doe");
  const queued = named(calls, "outbox.enqueue");
  expect(queued.length).toBe(1);
  expect(queued[0]!.params.accountId).toBe("jane@example.com");
  expect(String(queued[0]!.params.sendId).startsWith("send-")).toBe(true);
  // The editor closed; the draft waits in recovery under its send id.
  expect(app.shows("id:compose")).toBe(false);
});

test("after a send closes the editor, restarting reopens each held draft", async () => {
  const recovery: { record: any } = { record: { version: 1, active: false } };
  const { app, calls } = await start(recovery, "sent");
  for (const subject of ["Meeting notes", "Travel plans", "Lunch"]) {
    await app.press("id:new-message");
    await app.type("id:compose-subject", subject);
    await app.type("id:compose-body", subject + " body");
  }
  await app.type("id:compose-to", "ann@example.net,");
  await app.waitUntil(() => recovery.record.draft?.subject === "Lunch" && recovery.record.parked.length === 2);
  await app.press("id:compose-send");
  await app.waitUntil(() => named(calls, "outbox.forget").length === 1 && recovery.record.draft?.subject !== "Lunch");
  expect(app.shows("id:compose")).toBe(false);
  expect(recovery.record.active).toBe(true);
  expect(named(calls, "outbox.forget")[0]!.params.sendId).toBe(named(calls, "outbox.enqueue")[0]!.params.sendId);

  await app.window("main").pressClose();
  const restarted = await start(recovery);
  for (const subject of ["Meeting notes", "Travel plans"]) {
    await restarted.app.waitFor("id:compose");
    expect(restarted.app.value("id:compose-subject")).toBe(subject);
    expect(restarted.app.value("id:compose-body")).toContain(subject + " body");
    await restarted.app.press("id:compose-back");
    await restarted.app.press("id:compose-exit-discard");
  }
  expect(restarted.app.shows("id:compose")).toBe(false);
  expect(named(restarted.calls, "outbox.enqueue").length).toBe(0);
});

test("Undo brings the sent draft back", async () => {
  const { app, calls } = await start();
  await app.press("id:new-message");
  await app.waitFor("id:compose");
  await app.type("id:compose-to", "ann@example.net,");
  await app.type("id:compose-body", "Undo me");
  await app.press("id:compose-send");
  await app.waitFor("Undo", { timeout: 3000 });
  await app.press("Undo");
  await app.waitFor("id:compose");
  expect(named(calls, "outbox.undo").length).toBe(1);
  expect(named(calls, "outbox.undo")[0]!.params.accountId).toBe("jane@example.com");
});

test("Back on a changed draft asks; Save draft saves through its mailbox", async () => {
  const { app, calls } = await start();
  await app.press("id:new-message");
  await app.waitFor("id:compose");
  await app.type("id:compose-subject", "Later");
  await app.press("id:compose-back");
  await app.waitFor("Save this draft?");
  await app.press("id:compose-exit-save");
  await app.waitFor("Draft saved", { timeout: 3000 });
  const saved = named(calls, "gmail.saveDraft");
  expect(saved.length).toBe(1);
  expect(saved[0]!.params.accountId).toBe("jane@example.com");
});

for (const mode of ["reply", "replyAll", "forward"]) {
  test(`Microsoft drafts: ${mode} saves once through the original mailbox`, async () => {
    const { app, calls } = await start();
    await app.press("id:" + mode);
    await app.waitFor("id:compose");
    await app.type("id:compose-body", "Tomorrow");
    await app.press("id:compose-back");
    await app.press("id:compose-exit-save");
    await app.waitFor("Draft saved");
    const payload = { accountId: "m365:work@example.org", raw: "UkFX" };
    const writes = calls.filter((c) => c.method === "m365.createReply" || c.method.endsWith(".saveDraft") || c.method === "outbox.enqueue");
    expect(writes).toEqual(mode === "forward"
      ? [{ method: "m365.saveDraft", params: { ...payload, draftId: "" } }]
      : [{ method: "m365.createReply", params: { ...payload, id: "original" } }]);
  });
}

test("an unconfirmed Microsoft reply restores the editor without a second save or send", async () => {
  const calls: Call[] = [];
  const modules = backend(calls, undefined, "queued", "m365_draft_unconfirmed");
  const app = await open("./fixtures/ComposeApp.tsx", { modules, width: 1000, height: 760, platform: "linux" });
  await app.waitFor("id:reply");
  await app.press("id:reply");
  await app.waitFor("id:compose");
  await app.type("id:compose-body", "Keep my answer");
  await app.press("id:compose-back");
  await app.press("id:compose-exit-save");
  await app.waitFor("Could not save draft: m365_draft_unconfirmed");
  expect(app.shows("id:compose")).toBe(true);
  expect(app.value("id:compose-body")).toContain("Keep my answer");
  expect(named(calls, "m365.createReply").length).toBe(1);
  expect(named(calls, "m365.saveDraft").length).toBe(0);
  expect(named(calls, "outbox.enqueue").length).toBe(0);
});

test("a recovered reply cannot name an original in another mailbox", async () => {
  const draft = {
    draftKey: "k3", mode: "reply", accountId: "m365:work@example.org", replyMessageId: "acct-b\u001foriginal",
    to: "ann@example.net, ", subject: "Re: Plans", body: "Reply", userModified: true,
  };
  const { app, calls } = await start({ record: { version: 1, active: true, returnView: "list", draft, parked: [] } });
  await app.waitFor("id:compose");
  await app.type("id:compose-body", "Another day");
  await app.press("id:compose-back");
  await app.press("id:compose-exit-save");
  await app.waitFor("Could not save draft: The mailbox for this draft is unavailable");
  expect(app.shows("id:compose")).toBe(true);
  expect(named(calls, "message.compose").length).toBe(0);
  expect(named(calls, "m365.createReply").length).toBe(0);
  expect(named(calls, "m365.saveDraft").length).toBe(0);
});

test("A saved draft clears crash recovery, so it does not reopen on the next launch", async () => {
  const recovery = { record: { version: 1, active: false } as any };
  const { app } = await start(recovery);
  await app.press("id:new-message");
  await app.waitFor("id:compose");
  await app.type("id:compose-subject", "Saved already");
  await app.press("id:compose-back");
  await app.waitFor("Save this draft?");
  await app.press("id:compose-exit-save");
  await app.waitFor("Draft saved", { timeout: 3000 });
  // The write behind the toast is queued; give it a bounded moment to land.
  for (let i = 0; i < 40 && recovery.record.active !== false; i++) await new Promise((r) => setTimeout(r, 25));
  expect(recovery.record.active).toBe(false);
});

test("Saving one recovered draft keeps the other mailbox's draft and file through restart", async () => {
  const draft = { mode: "new", accountId: "jane@example.com", subject: "For Jane", userModified: true };
  const file = { filename: "notes.txt", path: "/tmp/notes.txt", size: 5 };
  const held = { mode: "new", accountId: "imap:sam@example.org", subject: "Notes", body: "For Sam", draftAttachments: [file], userModified: true };
  const recovery = { record: { version: 1, active: true, returnView: "list", draft, parked: [held] } as any };
  const { app, calls } = await start(recovery);
  await app.waitFor("id:compose");
  await app.press("id:compose-back");
  await app.press("id:compose-exit-save");
  await app.waitFor("Draft saved");
  await app.waitUntil(() => recovery.record.draft?.subject !== "For Jane" && !recovery.record.parked?.length);
  expect(named(calls, "message.compose").map((c) => c.params.fields.subject)).toEqual(["For Jane"]);
  expect(named(calls, "gmail.saveDraft").map((c) => c.params.accountId)).toEqual(["jane@example.com"]);
  expect(recovery.record.draft?.accountId).toBe("imap:sam@example.org");
  expect(app.value("id:compose-subject")).toBe("Notes");
  await app.waitFor("notes.txt");
  for (const { params } of named(calls, "compose.recoverySave")) {
    const drafts = [params.record.draft, ...(params.record.parked ?? [])];
    const sam = drafts.find((d) => d?.accountId === "imap:sam@example.org");
    expect(sam?.draftAttachments?.[0]?.path).toBe(file.path);
  }
  await app.window("main").pressClose();
  const restarted = await start(recovery);
  await restarted.app.waitFor("id:compose");
  expect(restarted.app.value("id:compose-body")).toContain("For Sam");
  await restarted.app.waitFor("notes.txt");
  expect(named(restarted.calls, "outbox.enqueue").length).toBe(0);
});

test("Editing a new draft keeps a pending save recoverable until the provider answers", async () => {
  const recovery = { record: { version: 1, active: false } as any };
  const { app, calls } = await start(recovery);
  await app.press("id:hold-save");
  await app.press("id:new-message");
  await app.type("id:compose-subject", "Still saving");
  await app.press("id:compose-back");
  await app.press("id:compose-exit-save");
  await app.waitFor("id:fail-save");
  await app.press("id:new-message");
  await app.type("id:compose-subject", "Working");
  await app.waitUntil(() => recovery.record.draft?.subject === "Working");
  expect(recovery.record.parked.map((d: any) => d.subject)).toEqual(["Still saving"]);
  await app.press("id:fail-save");
  await app.waitFor("Could not save draft: offline");
  expect(app.value("id:compose-subject")).toBe("Working");
  await app.press("id:compose-back");
  await app.press("id:compose-exit-discard");
  expect(app.value("id:compose-subject")).toBe("Still saving");
  await app.waitUntil(() => recovery.record.draft?.subject === "Still saving" && recovery.record.parked.length === 0);
  expect(named(calls, "outbox.enqueue").length).toBe(0);
});

for (const action of ["Save draft", "Undo", "Undo with failed save"]) {
  test(action + " keeps a recovered attachment that is still loading", async () => {
    const base = { mode: "new", accountId: "jane@example.com", userModified: true };
    const file = { filename: "notes.txt", path: "/tmp/notes.txt", size: 5 };
    const parked = [{ ...base, subject: "Notes", draftAttachments: [file] }];
    const draft = { ...base, subject: "First", to: "ann@example.net", body: "Hello" };
    const recovery = { record: { version: 1, active: true, draft, parked } as any };
    const { app, calls } = await start(recovery);
    await app.waitFor("id:compose");
    const undo = action !== "Save draft";
    if (undo) {
      await app.waitUntil(() => app.accessibility("id:compose-send")?.disabled === false);
      await app.press("id:compose-send");
      await app.waitFor("Undo");
      await app.press("id:new-message");
      await app.type("id:compose-subject", "Second");
    }
    await app.press("id:hold-file");
    await app.press("id:compose-back");
    await app.press("id:compose-exit-save");
    await app.waitFor("id:release-file");
    await app.waitFor("Draft saved");
    const failed = action === "Undo with failed save";
    if (failed) await app.press("id:hold-save");
    if (undo) {
      await app.keyboard.press("Alt+z");
      await app.waitUntil(() => app.value("id:compose-subject") === "First");
    } else {
      await app.press("id:compose-back");
      await app.press("id:compose-exit-save");
    }
    const notes = () => named(calls, "message.compose").filter((c) => c.params.fields.subject === "Notes");
    expect(notes().length).toBe(0);
    await app.press("id:release-file");
    await app.waitUntil(() => notes().length === 1);
    expect(notes()[0]!.params.fields.attachments.map((f: any) => f.data)).toEqual(["bm90ZXM="]);
    if (failed) {
      await app.press("id:fail-save");
      await app.waitFor("Could not save the newer draft: offline");
      await app.press("id:compose-discard");
      await app.waitFor("notes.txt");
      expect(app.value("id:compose-subject")).toBe("Notes");
    } else {
      await app.waitUntil(() => named(calls, "gmail.saveDraft").length === 2 && !recovery.record.parked?.length && recovery.record.draft?.subject !== "Notes");
    }
    expect(named(calls, "outbox.enqueue").length).toBe(undo ? 1 : 0);
  });
}

test("Save retries an unreadable recovered file before replacing the draft", async () => {
  const file = { filename: "notes.txt", path: "/tmp/retry.txt", size: 5 };
  const draft = { mode: "draft", accountId: "jane@example.com", subject: "Notes", sourceDraftId: "d1", draftAttachments: [file], userModified: true };
  const recovery = { record: { version: 1, active: true, draft, parked: [] } as any };
  const { app, calls } = await start(recovery);
  await app.waitFor("That file could not be read");
  await app.waitFor("Send is off: Remove or reattach notes.txt");
  await app.type("id:compose-body", "See attached");
  await app.waitUntil(() => recovery.record.draft?.body === "See attached");
  expect(recovery.record.draft.draftAttachments[0]?.path).toBe(file.path);
  await app.press("id:compose-back");
  await app.press("id:compose-exit-save");
  await app.waitFor("Draft saved");
  expect(named(calls, "message.compose").map((c) => c.params.fields.attachments[0]?.data)).toEqual(["bm90ZXM="]);
  expect(named(calls, "gmail.updateDraft").map((c) => c.params.id)).toEqual(["d1"]);
  expect(named(calls, "outbox.enqueue").length).toBe(0);
});

test("Closing an undone message keeps the displaced draft in recovery until its save finishes", async () => {
  const recovery = { record: { version: 1, active: false } as any };
  const { app, calls } = await start(recovery);
  await app.press("id:new-message");
  await app.type("id:compose-to", "ann@example.net,");
  await app.type("id:compose-body", "Undo me");
  await app.press("id:compose-send");
  await app.waitFor("Undo");
  await app.press("id:new-message");
  await app.type("id:compose-subject", "Still saving");
  await app.press("id:hold-save");
  await app.keyboard.press("Alt+z");
  await app.waitFor("id:fail-save");
  await app.press("id:compose-discard");
  await app.waitUntil(() => recovery.record.draft?.subject === "Still saving");
  expect(app.shows("id:compose")).toBe(false);
  await app.press("id:fail-save");
  await app.waitFor("Could not save the newer draft: offline");
  expect(app.value("id:compose-subject")).toBe("Still saving");
  expect(named(calls, "outbox.enqueue").length).toBe(1);
});

test("A recovered draft reopens after the accounts load", async () => {
  const draft = { draftKey: "k1", mode: "new", accountId: "jane@example.com", to: "ann@example.net, ", subject: "Recovered", body: "Kept", userModified: true };
  const { app } = await start({ record: { version: 1, active: true, returnView: "list", draft, parked: [] } });
  await app.waitFor("id:compose", { timeout: 4000 });
  await app.waitFor("Recovered");
});

test("A recovered draft of a missing mailbox says so and does not open", async () => {
  const draft = { draftKey: "k2", mode: "new", accountId: "gone", subject: "Orphan", body: "x", userModified: true };
  const { app } = await start({ record: { version: 1, active: true, returnView: "list", draft, parked: [] } });
  await app.waitFor("This draft belongs to an unavailable account.", { timeout: 4000 });
  expect(app.shows("id:compose")).toBe(false);
});
