// An IMAP server that stops accepting the saved password, on a stand-in
// backend (synthetic account and passwords, no server or keyring): the
// mailbox is signed out with the server's reason, its background checks stop
// instead of sending the refused password again, the keyring item stays, and
// its setup page asks for a new password and signs it in again.
import { expect, open, test } from "nsh/test";

const ID = "imap:jane@example.org";
const ACCOUNT = {
  id: ID, email: "jane@example.org", provider: "imap", label: "Jane",
  imap: { imapHost: "imap.example.org", imapPort: 993, smtpHost: "smtp.example.org", smtpPort: 465,
    username: "jane@example.org", aliases: [], insecure: false },
};
const ROW = {
  id: "1:INBOX", subject: "Live one", snippet: "Snippet", dateMs: Date.now() - 60000,
  from: { name: "Sender", email: "s@example.com" }, unread: false, labelIds: ["INBOX"],
};

interface Request { method: string; params: any }

function backend(options: { refuseListing?: string } = {}) {
  const requests: Request[] = [];
  // The code the server answers the saved password with; a stored replacement is accepted.
  let refusal = options.refuseListing ?? "";
  const events: unknown[] = [];
  // The client hears an event before it asks for the next one, so an empty
  // answer after the queue ran dry means every event sent was handled.
  let drained = true;
  const modules = {
    "omamail-native": {
      "Backend.request": async (method: string, params: any): Promise<any> => {
        requests.push({ method, params: JSON.parse(JSON.stringify(params ?? {})) });
        switch (method) {
          case "accounts.read":
            return { result: { revision: "r1", registry: { version: 1, accounts: [ACCOUNT], activeId: ID } } };
          case "imap.list":
            if (refusal) return { error: { code: -32000, message: refusal } };
            return { result: { page: { ids: [ROW.id], nextPageToken: "", estimate: 1 } } };
          case "imap.messages":
            return { result: { messages: [ROW] } };
          case "message.summaries":
            return { result: { summaries: params.messages } };
          case "mail.watch":
            return { result: { accountId: params.accountId, sequence: 1, estimate: 0, error: "", messages: [] } };
          case "mail.unwatch":
            return { result: { unwatched: true } };
          case "imap.folders":
            return { result: { folders: [] } };
          case "credentials.get":
            return { result: { found: true } };
          case "credentials.put":
            refusal = "";
            return { result: { stored: true } };
          default:
            return { result: null };
        }
      },
      // An empty queue ends the client's event pump (a pending one would keep
      // the app from going quiet); its next request starts it again.
      "Backend.nextEvent": () => {
        const event = events.shift() ?? null;
        if (event === null) drained = true;
        return event;
      },
      "Backend.shutdown": () => undefined,
      "Backend.os": () => "linux",
      // Answered analytics consent, so its prompt does not cover the window.
      "Backend.readConfig": (name: string) => name === "analytics.json" ? "false" : null,
      "Backend.writeConfig": () => undefined,
    },
  };
  function update(sequence: number, error: string) {
    events.push({ method: "mail.updated", params: { accountId: ID, sequence, estimate: 1, error, messages: [] } });
    drained = false;
  }
  const sent = (method: string) => requests.filter((r) => r.method === method);
  return { modules, requests, update, sent, drained: () => drained };
}

async function start(options: { refuseListing?: string } = {}) {
  const fake = backend(options);
  const app = await open("../../../App.tsx", { modules: fake.modules, width: 1280, height: 820, platform: "linux" });
  return { app, ...fake };
}

test("a background check the server refuses signs the mailbox out, stops checking, and Connect signs it in again", async () => {
  const { app, update, sent, drained, requests } = await start();
  await app.waitFor("text:Live one");
  await app.waitUntil(() => sent("mail.watch").length === 1);
  // The pump stops at an empty queue; the next request starts it again to
  // hear what was queued. Switching mailboxes sends one.
  update(2, "mail_auth_unavailable");
  await app.press("Unread");
  await app.waitUntil(drained);
  // A server that cannot check sign-ins right now refused no password.
  expect(sent("mail.unwatch").length).toBe(0);

  // Opening the settings sends a request but lists nothing, so only the
  // background check can tell the app the password was refused.
  const listings = sent("imap.list").length;
  update(3, "mail_auth_failed");
  await app.keyboard.press("ctrl+,");
  await app.waitUntil(drained);
  await app.waitUntil(() => sent("mail.unwatch").length === 1);
  expect(sent("mail.unwatch")[0].params.accountId).toBe(ID);
  expect(sent("imap.list").length).toBe(listings);
  // The keyring item stays, and the refused password is not checked again.
  expect(sent("credentials.delete").length).toBe(0);
  expect(sent("mail.watch").length).toBe(1);

  // Its setup page asks for a new password, with the reason.
  await app.waitFor("id:settings-mailbox-" + ID);
  await app.press("id:settings-mailbox-edit-" + ID);
  await app.waitFor("id:setup-connect");
  expect(app.shows("text:The server rejected the sign-in. Sign in again.")).toBe(true);
  expect(app.shows("id:setup-save")).toBe(false);

  await app.type("id:setup-password", "synthetic-new-password");
  await app.press("id:setup-connect");
  await app.waitUntil(() => sent("credentials.put").length === 1);
  const check = sent("imap.folders").at(-1)!;
  expect(check.params.credential).toBe("jane@example.org:synthetic-new-password");
  expect(sent("credentials.put")[0].params.secret).toBe("synthetic-new-password");
  // Signed in again, the reason is gone and the mailbox is watched again.
  await app.waitFor("text:The server rejected the sign-in. Sign in again.", { state: "gone" });
  await app.waitUntil(() => sent("mail.watch").length === 2);
  expect(requests.indexOf(sent("mail.watch")[1])).toBeGreaterThan(requests.indexOf(sent("credentials.put")[0]));
});

test("a listing refused for an expired password says so and stops the mailbox's checks", async () => {
  const { app, sent } = await start({ refuseListing: "mail_auth_expired" });
  await app.waitFor("text:The server says this password has expired. Create a new password or app password, then sign in again.");
  // Whether its watch began before the refusal or not, none is left running.
  await app.waitUntil(() => sent("mail.watch").length === sent("mail.unwatch").length);
  expect(sent("credentials.delete").length).toBe(0);

  // Reloading or switching mailboxes does not send the refused password again.
  const listings = sent("imap.list").length;
  await app.press("Unread");
  await app.waitFor("text:The server says this password has expired. Create a new password or app password, then sign in again.");
  await app.keyboard.press("F5");
  await app.press("Inbox");
  await app.waitFor("text:The server says this password has expired. Create a new password or app password, then sign in again.");
  expect(sent("imap.list").length).toBe(listings);
});
