// The list end to end on a stand-in backend: rows from imap.list / imap.messages /
// message.summaries, keyboard movement, an optimistic archive with the exact
// request the Qt client sent, a failed change put back where it was, and a
// saved draft reopened from its row menu.
import { expect, open, test } from "nsh/test";

const ACCOUNT = { email: "jane@example.com", provider: "imap", label: "Jane" };
const GMAIL = { email: "gmail@example.com", provider: "gmail", label: "Gmail" };
const NOW = Date.now();

function resource(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: `${n}:INBOX`, subject: `Subject ${n}`, snippet: `Snippet ${n}`, dateMs: NOW - n * 60000,
    from: { name: `Sender ${n}`, email: `s${n}@example.com` }, unread: n === 1, labelIds: ["INBOX"], ...extra,
  };
}

// A draft saved earlier: the list knows its headers, the full read its text.
const DRAFT = {
  id: "7:Drafts", subject: "Saved subject", snippet: "Saved body", dateMs: NOW, isDraft: true, labelIds: ["DRAFT"],
  from: { name: "Jane", email: "jane@example.com" },
  to: [{ name: "Ann Lee", email: "ann@example.net" }], cc: [{ email: "bob@example.net" }],
  bodyText: "Saved body",
};

type Options = {
  paged?: boolean;
  failModify?: boolean;
  unread?: number[];
  provider?: "imap" | "outlook";
  gmail?: "only" | "mixed";
  gmailList?: (query: string) => { ids: string[]; nextPageToken?: string; estimate?: number };
  gmailRow?: Record<string, unknown>;
};

function backend(options: Options = {}) {
  const calls: { method: string; params: any }[] = [];
  const numbers = options.paged ? Array.from({ length: 50 }, (_, i) => i + 1) : [1, 2, 3];
  const rows = numbers.map((n) => resource(n, options.unread ? { unread: options.unread.includes(n) } : {}));
  const gmailRow = resource(0, { id: "gmail1", subject: "Recent Gmail message", unread: false, ...options.gmailRow });
  const primary = { ...ACCOUNT, provider: options.provider ?? ACCOUNT.provider };
  const accounts = options.gmail === "only" ? [GMAIL] : options.gmail === "mixed" ? [GMAIL, primary] : [primary];
  const modules = {
    "omamail-native": {
      "Backend.request": (method: string, params: any): any => {
        calls.push({ method, params });
        switch (method) {
          case "accounts.read":
            return { result: { revision: "r1", registry: { version: 1, accounts, activeId: "" } } };
          case "gmail.list": {
            const page = options.gmailList?.(params.query);
            return {
              result: {
                ids: page ? page.ids : [gmailRow.id],
                nextPageToken: page?.nextPageToken ?? "",
                estimate: page?.estimate ?? (page ? page.ids.length : 1),
              },
            };
          }
          case "gmail.read":
            return { result: { ...gmailRow, ...options.gmailRow } };
          case "gmail.modify":
          case "gmail.trash":
          case "gmail.untrash":
            return { result: {} };
          case "imap.list": {
            if (options.paged) {
              const start = params.pageToken === "older" ? 50 : 0;
              const ids = [...rows, resource(51)].slice(start, start + params.limit).map((r) => r.id);
              return { result: { page: { ids, nextPageToken: start + ids.length < 51 ? "older" : "", estimate: 51 } } };
            }
            const listed = params.query === "folder:\\Drafts" ? [DRAFT] : rows;
            return { result: { page: { ids: listed.map((r) => r.id), nextPageToken: "", estimate: listed.length } } };
          }
          case "imap.messages":
            return { result: { messages: [...rows, resource(51), DRAFT].filter((r) => params.ids.includes(r.id)) } };
          case "message.summaries":
            return { result: { summaries: params.messages } };
          case "message.prepare":
            return { result: { summary: params.message, body: { text: params.message.bodyText ?? "" }, attachments: [] } };
          case "imap.trash":
            return { result: {} };
          case "imap.modify":
            return options.failModify ? { error: { code: -32000, message: "request_timed_out" } } : { result: {} };
          default:
            return { result: null };
        }
      },
      "Backend.nextEvent": () => null,
      "Backend.shutdown": () => undefined,
      "Backend.os": () => "linux",
      "Backend.readConfig": (name: string) => name === "analytics.json" ? "false" : null,
      "Backend.writeConfig": () => undefined,
    },
  };
  return { modules, calls };
}

async function start(options: Options = {}) {
  const fake = backend(options);
  const app = await open("../../../App.tsx", {
    modules: fake.modules, width: 1280, height: 820, platform: "linux",
    storage: options.gmail === "mixed" ? { "omamail.settings": JSON.stringify({ unifiedMailboxes: true }) } : {},
  });
  if (options.gmail !== "only") await app.waitFor("text:Subject 3");
  if (options.gmail) await app.waitFor("text:Recent Gmail message");
  return { app, calls: fake.calls };
}

test("rows show sender, subject and snippet in listing order", async () => {
  const { app, calls } = await start();
  expect(app.shows("text:Sender 1")).toBe(true);
  expect(app.shows("text:Snippet 2")).toBe(true);
  const list = calls.find((c) => c.method === "imap.list");
  expect(list?.params.query).toBe("folder:INBOX");
  expect(list?.params.progressive).toBe(false);
});

test("j opens the next row and e archives it with the Qt request", async () => {
  const { app, calls } = await start({ unread: [] });
  await app.keyboard.press("j");
  await app.keyboard.press("e");
  await app.waitFor("text:Subject 1", { state: "gone" });
  await app.waitUntil(() => calls.some((c) => c.method === "imap.modify"));
  const modify = calls.find((c) => c.method === "imap.modify")!;
  expect(modify.params.ids).toEqual(["1:INBOX"]);
  expect(modify.params.removeLabelIds).toEqual(["INBOX"]);
  await app.waitFor("text:Archived");
});

test("the row's quick archive (pointer only) archives that row with the Qt request", async () => {
  const { app, calls } = await start();
  await app.hover("text:Subject 2");
  // A lane action, not a Tab stop (ui's roving-macos.test.tsx, "Tab from a row
  // goes to the next row, never to its quick actions"): named by the row's testID and the action.
  await app.press("id:message-row-1-archive");
  await app.waitFor("text:Subject 2", { state: "gone" });
  await app.waitUntil(() => calls.some((c) => c.method === "imap.modify"));
  const modify = calls.find((c) => c.method === "imap.modify")!;
  expect(modify.params.ids).toEqual(["2:INBOX"]);
  expect(modify.params.removeLabelIds).toEqual(["INBOX"]);
  expect(app.shows("text:Subject 1")).toBe(true);
});

test("a failed archive puts the row back and says why", async () => {
  const { app } = await start({ failModify: true, unread: [] });
  await app.keyboard.press("j");
  await app.keyboard.press("e");
  await app.waitFor("text:The mail server took too long to answer");
  await app.waitFor("text:Subject 1");
});

test("IMAP archive confirms the move without offering Undo for the old UID", async () => {
  const { app, calls } = await start({ unread: [] });
  await app.keyboard.press("j");
  await app.keyboard.press("e");
  await app.waitFor("text:Archived");
  expect(app.shows("text:Subject 1")).toBe(false);
  expect(app.shows("label:Undo")).toBe(false);
  expect(calls.filter((c) => c.method === "imap.modify").length).toBe(1);
  // The server accepted the move but its next listing still has the old id.
  const before = calls.length;
  await app.keyboard.press("F5");
  await app.waitUntil(() => calls.slice(before).some((c) => c.method === "imap.messages" && c.params.ids.includes("1:INBOX")));
  expect(app.shows("text:Subject 1")).toBe(false);
  expect(app.shows("text:Subject 2")).toBe(true);
});

test("a stale page full of archived messages still lets you reach older mail", async () => {
  const { app, calls } = await start({ paged: true, unread: [] });
  await app.keyboard.press("ctrl+a");
  await app.waitFor("text:50 selected");
  await app.keyboard.press("e");
  await app.waitFor("text:50 messages archived");
  const before = calls.length;
  await app.keyboard.press("F5");
  await app.waitUntil(() => calls.slice(before).some((c) => c.method === "imap.messages" && c.params.ids.length === 50));
  await app.waitFor("label:Load more");
  expect(app.shows("text:No messages on this page")).toBe(true);
  await app.press("label:Load more");
  await app.waitFor("text:Subject 51");
  expect(calls.filter((c) => c.method === "imap.list" && c.params.pageToken === "older").length).toBe(1);
  expect(app.texts().filter((t) => /^Subject [0-9]+$/.test(t))).toEqual(["Subject 51"]);
  // The next refresh still lists all 51 ids, including those just archived.
  const again = calls.length;
  await app.keyboard.press("F5");
  await app.waitUntil(() => calls.slice(again).some((c) => c.method === "imap.messages"));
  expect(calls.slice(again).find((c) => c.method === "imap.list")!.params.limit).toBe(51);
  expect(app.texts().filter((t) => /^Subject [0-9]+$/.test(t))).toEqual(["Subject 51"]);
});

test("Outlook trash confirms the move without offering Undo for the old UID", async () => {
  const { app, calls } = await start({ provider: "outlook", unread: [] });
  await app.keyboard.press("j");
  await app.keyboard.press("d");
  await app.waitFor("text:Moved to trash");
  expect(app.shows("text:Subject 1")).toBe(false);
  expect(app.shows("label:Undo")).toBe(false);
  expect(calls.filter((c) => c.method === "imap.trash").length).toBe(1);
});

test("Command-Delete moves the cursor's message to the trash, as d does", async () => {
  const { app, calls } = await start({ provider: "outlook", unread: [] });
  await app.keyboard.press("j");
  await app.keyboard.press("mod+backspace");
  await app.waitFor("text:Moved to trash");
  expect(app.shows("text:Subject 1")).toBe(false);
  expect(calls.filter((c) => c.method === "imap.trash").length).toBe(1);
});

test("Shift+Down extends the selection and Command-Delete trashes every selected row", async () => {
  const { app, calls } = await start({ provider: "outlook", unread: [] });
  await app.keyboard.press("j");
  await app.keyboard.press("shift+down");
  await app.waitFor("text:2 selected");
  await app.keyboard.press("shift+down");
  await app.waitFor("text:3 selected");
  await app.keyboard.press("shift+up");
  await app.waitFor("text:2 selected");
  await app.keyboard.press("mod+backspace");
  await app.waitFor("text:Subject 1", { state: "gone" });
  await app.waitFor("text:Subject 2", { state: "gone" });
  expect(app.shows("text:Subject 3")).toBe(true);
  expect(calls.filter((c) => c.method === "imap.trash").length).toBeGreaterThan(0);
});

test("Shift+click ticks the range from the cursor and clears it again; Ctrl+click toggles one row (#400)", async () => {
  const { app } = await start({ unread: [] });
  await app.keyboard.press("j");
  await app.keyboard.down("shift");
  await app.press("id:message-row-2");
  await app.keyboard.up("shift");
  await app.waitFor("text:3 selected");
  await app.keyboard.down("shift");
  await app.press("id:message-row-0");
  await app.keyboard.up("shift");
  await app.waitFor("text:3 selected", { state: "gone" });
  await app.keyboard.down("control");
  await app.press("id:message-row-1");
  await app.keyboard.up("control");
  await app.waitFor("text:1 selected");
});

test("Option+Down and Option+Up jump to the last and the first message", async () => {
  const { app } = await start({ unread: [] });
  await app.keyboard.press("alt+down");
  await app.keyboard.press("x");
  await app.waitFor("text:1 selected");
  await app.keyboard.press("alt+up");
  await app.keyboard.press("shift+down");
  // The run starts at the first row and leaves the last one ticked.
  await app.waitFor("text:3 selected");
});

test("a Gmail-only archive offers Undo for the stable ID", async () => {
  const { app, calls } = await start({ gmail: "only" });
  await app.keyboard.press("j");
  await app.keyboard.press("e");
  await app.waitFor("text:Recent Gmail message", { state: "gone" });
  await app.waitFor("label:Undo");
  expect(calls.filter((c) => c.method === "gmail.modify").length).toBe(1);
  await app.press("label:Undo");
  await app.waitFor("text:Recent Gmail message");
  const before = calls.length;
  await app.keyboard.press("F5");
  await app.waitUntil(() => calls.slice(before).some((c) => c.method === "gmail.read"));
  expect(app.shows("text:Recent Gmail message")).toBe(true);
});

test("restoring a trashed Gmail message lets it show again in one-page and paged Inboxes", async () => {
  for (const paged of [false, true]) {
    let inInbox = true;
    const { app, calls } = await start({
      gmail: "only",
      gmailList: (query) => {
        if (query === "in:trash") return { ids: inInbox ? [] : ["gmail1"] };
        return { ids: inInbox ? ["gmail1"] : [], nextPageToken: paged ? "older" : "", estimate: paged ? 60 : inInbox ? 1 : 0 };
      },
    });
    await app.keyboard.press("j");
    await app.keyboard.press("d");
    await app.waitFor("text:Recent Gmail message", { state: "gone" });
    await app.waitUntil(() => calls.some((c) => c.method === "gmail.trash"));
    inInbox = false;
    if (paged) {
      const refreshBefore = calls.length;
      await app.keyboard.press("F5");
      await app.waitUntil(() => calls.slice(refreshBefore).some((c) => c.method === "gmail.list" && c.params.query === "in:inbox"));
    }
    await app.press("id:mailbox-trash");
    await app.waitFor("text:Recent Gmail message");
    await app.keyboard.press("j");
    await app.keyboard.press("d");
    await app.waitFor("text:Recent Gmail message", { state: "gone" });
    await app.waitUntil(() => calls.some((c) => c.method === "gmail.untrash"));
    inInbox = true;
    await app.press("id:mailbox-inbox");
    await app.waitFor("text:Recent Gmail message");
    const again = calls.length;
    await app.keyboard.press("F5");
    await app.waitUntil(() => calls.slice(again).some((c) => c.method === "gmail.read"));
    expect(app.shows("text:Recent Gmail message")).toBe(true);
  }
});

test("flag changes in All mail do not unhide an archived message, but Move to Inbox does", async () => {
  const rowState: Record<string, unknown> = { inInbox: true, unread: true };
  const { app, calls } = await start({ gmail: "only", gmailRow: rowState });
  await app.keyboard.press("j");
  await app.keyboard.press("e");
  await app.waitFor("text:Recent Gmail message", { state: "gone" });
  await app.waitUntil(() => calls.some((c) => c.method === "gmail.modify"));
  rowState.inInbox = false;
  // Open in All mail (auto-marks read) and star it: still archived, so stale Inbox stays clear.
  await app.press("id:mailbox-all");
  await app.waitFor("text:Recent Gmail message");
  await app.press("id:message-row-0");
  await app.keyboard.press("s");
  await app.waitUntil(() => calls.filter((c) => c.method === "gmail.modify").length >= 3);
  const staleInbox = calls.length;
  await app.press("id:mailbox-inbox");
  await app.waitUntil(() => calls.slice(staleInbox).some((c) => c.method === "gmail.read"));
  expect(app.shows("text:Recent Gmail message")).toBe(false);
  // Move to Inbox from All mail ends the Inbox removal.
  await app.press("id:mailbox-all");
  await app.waitFor("text:Recent Gmail message");
  await app.rightClick("id:message-row-0");
  await app.press("text:Move to Inbox");
  await app.waitUntil(() => calls.some((c) => c.method === "gmail.modify" && c.params.addLabelIds?.includes("INBOX")));
  await app.press("id:mailbox-inbox");
  await app.waitFor("text:Recent Gmail message");
});

test("a stale refresh does not bring back a message reported as spam", async () => {
  const { app, calls } = await start({ gmail: "only" });
  await app.rightClick("id:message-row-0");
  await app.press("text:Report spam");
  await app.waitFor("text:Recent Gmail message", { state: "gone" });
  await app.waitUntil(() => calls.some((c) => c.method === "gmail.modify" && c.params.addLabelIds?.includes("SPAM")));
  const before = calls.length;
  await app.keyboard.press("F5");
  await app.waitUntil(() => calls.slice(before).some((c) => c.method === "gmail.read"));
  expect(app.shows("text:Recent Gmail message")).toBe(false);
});

test("a mixed archive does not offer a partial Undo when Gmail is first", async () => {
  const { app, calls } = await start({ gmail: "mixed", unread: [] });
  expect(app.shows("id:message-row-0 >> text:Recent Gmail message")).toBe(true);
  await app.keyboard.press("ctrl+a");
  await app.waitFor("text:4 selected");
  await app.keyboard.press("e");
  await app.waitFor("text:4 messages archived");
  expect(app.shows("label:Undo")).toBe(false);
  expect(calls.filter((c) => c.method === "gmail.modify" || c.method === "imap.modify").map((c) => c.method).sort()).toEqual([
    "gmail.modify", "imap.modify",
  ]);
});

test("Undo still reverses an IMAP flag change on the original UID", async () => {
  const { app, calls } = await start({ unread: [] });
  await app.keyboard.press("j");
  await app.keyboard.press("s");
  await app.waitFor("label:Undo");
  await app.press("label:Undo");
  await app.waitUntil(() => calls.filter((c) => c.method === "imap.modify").length === 2);
  const [star, unstar] = calls.filter((c) => c.method === "imap.modify");
  expect(star.params.addLabelIds).toEqual(["STARRED"]);
  expect(unstar.params.removeLabelIds).toEqual(["STARRED"]);
  expect(unstar.params.ids).toEqual(star.params.ids);
});

test("Ctrl+A checks every loaded row and the batch bar acts on all of them", async () => {
  const { app, calls } = await start();
  await app.keyboard.press("ctrl+a");
  await app.waitFor("text:3 selected");
  await app.press("Mark read");
  await app.waitUntil(() => calls.some((c) => c.method === "imap.modify"));
  const modify = calls.find((c) => c.method === "imap.modify")!;
  expect(modify.params.ids.length).toBe(3);
  expect(modify.params.removeLabelIds).toEqual(["UNREAD"]);
  await app.keyboard.press("escape");
  await app.waitFor("text:3 selected", { state: "gone" });
});

test("opening an unread row marks it read at once, before the reader has its body", async () => {
  // This stand-in answers reader.open with nothing, so no body ever arrives:
  // the read cannot wait for one.
  const { app, calls } = await start();
  await app.press("id:message-row-0");
  await app.waitUntil(() => calls.some((c) => c.method === "imap.modify"));
  const modify = calls.filter((c) => c.method === "imap.modify");
  expect(modify.length).toBe(1);
  expect(modify[0].params.ids).toEqual(["1:INBOX"]);
  expect(modify[0].params.removeLabelIds).toEqual(["UNREAD"]);
  // Quietly: once the change has settled, no toast offers its Undo.
  await app.wait(300);
  expect(app.shows("text:Marked read")).toBe(false);
});

test("in Unread, the opened row goes read but stays, and the reader stays on it", async () => {
  // Were the row to leave, the reader would move to the next unread row, which
  // would go read on opening in turn, and so on down the view.
  const { app, calls } = await start({ unread: [1, 2, 3] });
  await app.press("id:mailbox-unread");
  await app.waitUntil(() => calls.some((c) => c.method === "imap.list" && c.params.query !== "folder:INBOX"));
  await app.waitFor("text:Subject 3");
  await app.press("id:message-row-0");
  await app.waitUntil(() => calls.some((c) => c.method === "imap.modify"));
  await app.wait(300);
  const modify = calls.filter((c) => c.method === "imap.modify");
  expect(modify.length).toBe(1);
  expect(modify[0].params.ids).toEqual(["1:INBOX"]);
  expect(app.shows("text:Subject 1")).toBe(true);
  expect(app.shows("text:Subject 2")).toBe(true);
});

test("a right-click opens the row's menu", async () => {
  const { app } = await start();
  await app.rightClick("id:message-row-1");
  await app.waitFor("text:Reply all");
  expect(app.shows("text:Move to trash")).toBe(true);
});

test("Mark these read marks the loaded unread rows, as Qt's markAllRead did", async () => {
  const { app, calls } = await start({ unread: [1, 3] });
  await app.press("label:Menu");
  await app.press("Mark these read");
  await app.waitUntil(() => calls.some((c) => c.method === "imap.modify"));
  const modify = calls.filter((c) => c.method === "imap.modify");
  expect(modify.length).toBe(1);
  // Only the unread rows that are loaded: never a whole-mailbox request.
  expect(modify[0].params.ids.slice().sort()).toEqual(["1:INBOX", "3:INBOX"]);
  expect(modify[0].params.removeLabelIds).toEqual(["UNREAD"]);
  await app.waitFor("text:2 messages marked read");
});

test("the row menu is held by the message: Escape closes it and clears the target", async () => {
  const { app } = await start();
  await app.rightClick("id:message-row-1");
  await app.waitFor("text:Reply all");
  await app.keyboard.press("escape");
  await app.waitFor("text:Reply all", { state: "gone" });
  // Open again on another row: the menu follows that message.
  await app.rightClick("id:message-row-2");
  await app.waitFor("text:Reply all");
});

test("Continue editing opens a saved draft with what was written in it", async () => {
  const { app, calls } = await start();
  await app.press("id:mailbox-drafts");
  await app.waitFor("text:Saved subject");
  await app.rightClick("id:message-row-0");
  await app.press("text:Continue editing");
  await app.waitFor("id:compose");
  await app.waitUntil(() => app.value("id:compose-body") === "Saved body");
  expect(app.value("id:compose-subject")).toBe("Saved subject");
  // Saved again, it keeps its recipients and replaces the copy it came from.
  await app.type("id:compose-body", " and more");
  await app.press("id:compose-back");
  await app.press("id:compose-exit-save");
  await app.waitUntil(() => calls.some((c) => c.method === "message.compose"));
  const fields = calls.find((c) => c.method === "message.compose")!.params.fields;
  expect(fields.to).toBe("Ann Lee <ann@example.net>");
  expect(fields.cc).toBe("bob@example.net");
  expect(fields.subject).toBe("Saved subject");
  expect(fields.draftId).toBe("7:Drafts");
});
