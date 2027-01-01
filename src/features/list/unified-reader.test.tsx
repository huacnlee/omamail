// All mailboxes on a stand-in backend: two IMAP accounts merged into one
// list, and the reader following each row the person opens.
import { expect, open, test } from "nsh/test";

const JANE = { id: "imap:jane@example.com", email: "jane@example.com", provider: "imap", label: "Jane" };
const SAM = { id: "imap:sam@example.net", email: "sam@example.net", provider: "imap", label: "Sam" };
const NOW = Date.now();

function row(owner: string, n: number, unread: boolean) {
  return {
    id: `${n}:INBOX`, subject: `${owner} subject ${n}`, snippet: `${owner} snippet ${n}`, dateMs: NOW - n * 60000,
    from: { name: `${owner} sender ${n}`, email: `s${n}@example.com` }, unread, labelIds: ["INBOX"],
  };
}

function backend(unread: boolean) {
  const calls: { method: string; params: any }[] = [];
  // A working query cache: what the list writes back is what a later visit paints first.
  const cache: Record<string, Record<string, any>> = {};
  const rows: Record<string, ReturnType<typeof row>[]> = {
    [JANE.id]: [row("Jane", 1, unread), row("Jane", 3, unread)],
    [SAM.id]: [row("Sam", 2, unread), row("Sam", 4, unread)],
  };
  const modules = {
    "omamail-native": {
      "Backend.request": (method: string, params: any): any => {
        calls.push({ method, params });
        const own = rows[params?.accountId] ?? [];
        switch (method) {
          case "accounts.read":
            return { result: { revision: "r1", registry: { version: 1, accounts: [JANE, SAM], activeId: "" } } };
          case "imap.list":
            return { result: { page: { ids: own.map((r) => r.id), nextPageToken: "", estimate: own.length } } };
          case "imap.messages":
            return { result: { messages: own.filter((r) => params.ids.includes(r.id)) } };
          case "message.summaries":
            return { result: { summaries: params.messages } };
          case "imap.modify":
            return { result: {} };
          case "cache.queryRestore":
            return { result: { generation: 1, store: { account: params.accountId.slice(5) } } };
          case "cache.queryBind":
            return { result: { store: { account: params.email } } };
          case "cache.queryGet":
            return { result: cache[params.accountId]?.[params.query + "|" + params.limit] ?? null };
          case "cache.queryPut":
            (cache[params.accountId] ??= {})[params.key] = params.page;
            return { result: {} };
          case "cache.queryInvalidate": {
            const pages: Record<string, any> = cache[params.accountId] ?? {};
            for (const key of Object.keys(pages)) {
              if (pages[key].summaries.some((r: any) => params.ids.includes(r.id))) delete pages[key];
            }
            return { result: {} };
          }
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
  return { modules, calls, rows };
}

/** The change settled: after the server answered, the list dropped the cached pages and wrote itself back. */
function settled(calls: { method: string }[]): boolean {
  const methods = calls.map((c) => c.method);
  const dropped = methods.lastIndexOf("cache.queryInvalidate");
  return methods.indexOf("imap.modify") >= 0 && dropped >= 0 && methods.indexOf("cache.queryPut", dropped) > dropped;
}

async function start(unread: boolean) {
  const fake = backend(unread);
  const app = await open("../../../App.tsx", {
    modules: fake.modules, width: 1280, height: 820, platform: "linux",
    storage: { "omamail.settings": JSON.stringify({ unifiedMailboxes: true }) },
  });
  await app.waitFor("text:Sam subject 4");
  return { app, calls: fake.calls };
}

for (const unread of [false, true]) {
  test(`in All mailboxes the reader follows each opened row (${unread ? "unread" : "read"} rows)`, async () => {
    const { app, calls } = await start(unread);
    const opened = () => calls.filter((c) => c.method === "reader.open" && c.params.cacheOnly === false).map((c) => c.params.accountId + " " + c.params.id);
    await app.press("text:Jane subject 1");
    await app.waitUntil(() => opened().includes("imap:jane@example.com 1:INBOX"));
    await app.press("text:Sam subject 2");
    await app.waitUntil(() => opened().includes("imap:sam@example.net 2:INBOX"));
    await app.press("text:Jane subject 3");
    await app.waitUntil(() => opened().includes("imap:jane@example.com 3:INBOX"));
    expect(opened()).toEqual(["imap:jane@example.com 1:INBOX", "imap:sam@example.net 2:INBOX", "imap:jane@example.com 3:INBOX"]);
  });
}

test("after Settings and back, the reader still follows the opened row", async () => {
  // Settings replaces the mail panes, so the reader unmounts and mounts again;
  // the remounted reader must follow the selection as the first one did.
  const { app, calls } = await start(false);
  const opened = () => calls.filter((c) => c.method === "reader.open" && c.params.cacheOnly === false).map((c) => c.params.id);
  await app.press("text:Jane subject 1");
  await app.waitUntil(() => opened().includes("1:INBOX"));
  await app.keyboard.press("Control+,");
  await app.waitFor("text:Settings");
  await app.keyboard.press("Escape");
  await app.waitFor("text:Sam subject 2");
  await app.press("text:Sam subject 2");
  await app.waitUntil(() => opened().includes("2:INBOX"));
  expect(opened()).toEqual(["1:INBOX", "2:INBOX"]);
});

for (const unifiedView of [false, true]) {
  test(`in Unread${unifiedView ? " (All mailboxes)" : ""}, opening a row drops its unread dot and keeps the row`, async () => {
    const fake = backend(true);
    const app = await open("../../../App.tsx", {
      modules: fake.modules, width: 1280, height: 820, platform: "linux",
      storage: unifiedView ? { "omamail.settings": JSON.stringify({ unifiedMailboxes: true }) } : {},
    });
    await app.waitFor("text:Jane subject 3");
    await app.press("id:mailbox-unread");
    await app.waitUntil(() => fake.calls.some((c) => c.method === "imap.list" && c.params.query !== "folder:INBOX"));
    await app.waitFor("text:Jane subject 1");
    const label = () => String(app.accessibility("id:message-row-0")?.label ?? "");
    expect(label().startsWith("Unread")).toBe(true);
    await app.press("text:Jane subject 1");
    await app.waitUntil(() => settled(fake.calls));
    expect(app.shows("text:Jane subject 1")).toBe(true);
    expect(label().includes("Jane subject 1")).toBe(true);
    expect(label().startsWith("Unread")).toBe(false);
  });
}

test("in Unread, a reload that still lists the opened row unread does not bring its dot back", async () => {
  // The server has not applied the read yet (a queued Gmail change, a lagging
  // index): its answer still says unread, and the row stays read. F5 paints
  // the list's own cache first, which already shows it read: that echo must
  // not count as the server agreeing.
  const fake = backend(true);
  const app = await open("../../../App.tsx", { modules: fake.modules, width: 1280, height: 820, platform: "linux" });
  await app.waitFor("text:Jane subject 3");
  await app.press("id:mailbox-unread");
  await app.waitFor("text:Jane subject 1");
  const label = () => String(app.accessibility("id:message-row-0")?.label ?? "");
  await app.press("text:Jane subject 1");
  await app.waitUntil(() => settled(fake.calls));
  const count = (method: string) => fake.calls.filter((c) => c.method === method).length;
  // The server's next answer is marked by another row's new subject, so the
  // live reload is known to have landed, not just the cache paint.
  fake.rows[JANE.id][1] = { ...fake.rows[JANE.id][1], subject: "Jane subject 3 again" };
  const gets = count("cache.queryGet");
  await app.keyboard.press("F5");
  await app.waitUntil(() => count("cache.queryGet") > gets);
  await app.waitFor("text:Jane subject 3 again");
  expect(label().includes("Jane subject 1")).toBe(true);
  expect(label().startsWith("Unread")).toBe(false);
});
