// Adding a mailbox end to end, on a stand-in backend: the chooser on a first
// run, the IMAP form, and where the password goes. The credential is
// synthetic; the test checks it reaches only the keyring call and the folder
// check, never the registry the backend writes to disk.
import { expect, open, test } from "nsh/test";

const SECRET = "synthetic-app-password-1";

interface Request {
  method: string;
  params: any;
}

function backend(requests: Request[], options: { refuse?: boolean } = {}) {
  let saved: any = { version: 1, accounts: [], activeId: "" };
  return {
    "omamail-native": {
      "Backend.request": (method: string, params: any): any => {
        requests.push({ method, params: JSON.parse(JSON.stringify(params ?? {})) });
        switch (method) {
          case "accounts.read":
            return { result: { revision: "r" + requests.length, registry: saved } };
          case "accounts.save":
            saved = params.registry;
            return { result: { revision: "r" + requests.length } };
          case "imap.folders":
            return options.refuse ? { error: { code: -32000, message: "imap_auth_failed" } } : { result: { folders: [] } };
          case "credentials.get":
            return { result: { found: false } };
          case "credentials.put":
            return { result: { stored: true } };
          case "system.info":
            return { result: { version: "0.12.0", apiVersion: 10, capabilities: { agent: false } } };
          default:
            return { result: null };
        }
      },
      "Backend.nextEvent": () => null,
      "Backend.shutdown": () => undefined,
      "Backend.os": () => "linux",
      "Backend.readConfig": (name: string) => name === "analytics.json" ? "false" : null,
      "Backend.writeConfig": () => undefined,
      "Backend.writeAnalyticsConsent": (_allowed: boolean): void => {},
    },
  };
}

test("a first run opens the chooser, and IMAP signs in through the keyring", async () => {
  const requests: Request[] = [];
  const modules = backend(requests);
  const consent: boolean[] = [];
  modules["omamail-native"]["Backend.readConfig"] = () => null;
  modules["omamail-native"]["Backend.writeAnalyticsConsent"] = (allowed) => {
    consent.push(allowed);
  };
  const app = await open("../../../App.tsx", { modules, width: 1280, height: 820 });
  await app.waitFor("id:analytics-consent-cancel");
  await app.press("id:analytics-consent-cancel");
  await app.waitUntil(() => consent[0] === false);
  await app.waitFor("text:Add a mailbox");
  expect(app.shows("text:Which kind?")).toBe(true);
  await app.press("id:provider-imap");
  await app.waitFor("id:setup-address");
  await app.type("id:setup-address", "jane@example.org");
  await app.type("id:setup-password", SECRET);
  await app.press("id:setup-connect");
  await app.waitUntil(() => requests.some((r) => r.method === "credentials.put"));

  const put = requests.find((r) => r.method === "credentials.put")!;
  expect(put.params.kind).toBe("imap-password");
  expect(put.params.accountId).toBe("imap:jane@example.org");
  const check = requests.find((r) => r.method === "imap.folders")!;
  expect(check.params.settings.imapHost).toBe("imap.example.org");

  // The forbidden effect: the password in what is saved to disk.
  const saves = requests.filter((r) => r.method === "accounts.save");
  expect(saves.length > 0).toBe(true);
  for (const save of saves) expect(JSON.stringify(save.params).indexOf(SECRET)).toBe(-1);
});

test("a refused password is said, and nothing is stored", async () => {
  const requests: Request[] = [];
  const app = await open("../../../App.tsx", { modules: backend(requests, { refuse: true }), width: 1280, height: 820 });
  await app.waitFor("id:provider-imap");
  await app.press("id:provider-imap");
  await app.type("id:setup-address", "jane@example.org");
  await app.type("id:setup-password", SECRET);
  await app.press("id:setup-connect");
  await app.waitUntil(() => requests.some((r) => r.method === "imap.folders"));
  await app.waitFor("id:setup-connect");
  expect(requests.some((r) => r.method === "credentials.put")).toBe(false);
  for (const r of requests.filter((x) => x.method === "accounts.save"))
    expect(JSON.stringify(r.params).indexOf(SECRET)).toBe(-1);
});

test("settings lists the mailbox, and Edit... opens its form without the password", async () => {
  const requests: Request[] = [];
  const modules = backend(requests);
  const app = await open("../../../App.tsx", { modules, width: 1280, height: 820 });
  // A mailbox added through the form first, so the registry holds one.
  await app.press("id:provider-imap");
  await app.type("id:setup-address", "jane@example.org");
  await app.type("id:setup-password", SECRET);
  await app.press("id:setup-connect");
  await app.waitUntil(() => requests.some((r) => r.method === "credentials.put"));
  await app.keyboard.press("meta+,");
  await app.waitFor("id:settings-page");
  await app.waitFor("id:settings-mailbox-imap:jane@example.org");
  await app.press("id:settings-mailbox-edit-imap:jane@example.org");
  await app.waitFor("id:setup-password");
  expect(app.shows("text:" + SECRET)).toBe(false);
});

// The plugin-settings.json import is covered by settings/model.test.ts: a
// stand-in module answers with a promise, so the synchronous readConfig the
// store does cannot see a stand-in file here (see src/shell/Shell.test.tsx).

// A release backend ships a Google client, but a user whose sign-in it cannot
// finish still brings their own, as the Qt client allowed.
test("with a shipped Google client, Change... saves the user's own client", async () => {
  const requests: Request[] = [];
  const modules = backend(requests);
  const native: Record<string, (...args: any[]) => any> = modules["omamail-native"];
  const request = native["Backend.request"];
  native["Backend.request"] = (method: string, params: any): any =>
    method === "auth.builtinClient"
      ? { result: { clientId: "999-shipped.apps.googleusercontent.com", clientSecret: "GOCSPX-shipped" } }
      : request(method, params);
  const written: Record<string, string> = {};
  native["Backend.writeConfig"] = (name: string, text: string) => {
    written[name] = text;
  };
  native["Backend.readConfig"] = (name: string) => (name === "analytics.json" ? "false" : written[name] ?? null);
  const app = await open("../../../App.tsx", { modules, width: 1280, height: 820 });
  await app.waitFor("id:provider-gmail");
  await app.press("id:provider-gmail");
  await app.waitFor("text:Using Omamail's Google client");
  expect(app.shows("id:gmail-client-id")).toBe(false);
  await app.press("text:Change...");
  await app.waitFor("id:gmail-client-id");
  await app.type("id:gmail-client-id", "123-own.apps.googleusercontent.com");
  await app.type("id:gmail-client-secret", "GOCSPX-own");
  await app.press("id:gmail-save-client");
  await app.waitUntil(() => !!written["credentials.json"]);
  const saved = JSON.parse(written["credentials.json"]).installed;
  expect(saved.client_id).toBe("123-own.apps.googleusercontent.com");
  expect(saved.client_secret).toBe("GOCSPX-own");
  // Reading the file back is not checked: a stand-in module answers with a
  // promise, so the synchronous readConfig cannot see it (see the note below).
});

test("Microsoft 365 uses the browser by default and cancels it before switching to device codes", async () => {
  const requests: Request[] = [];
  const modules = backend(requests);
  const native: Record<string, (...args: any[]) => any> = modules["omamail-native"];
  const request = native["Backend.request"];
  const requestId = "0123456789abcdef0123456789abcdef";
  const url = "https://login.microsoftonline.com/example.org/oauth2/v2.0/authorize?state=synthetic";
  let approved = false;
  native["Backend.request"] = (method: string, params: any): any => {
    const reply = request(method, params);
    switch (method) {
      case "m365.browserBegin":
        return { result: { requestId, url, expiresIn: 300 } };
      case "m365.signInPoll":
        return { result: { state: approved ? "signedIn" : "pending" } };
      case "m365.verify":
        return { result: { ok: true } };
      case "m365.signOut":
        return { result: { signedOut: true } };
      case "m365.signInBegin":
        return { result: { requestId: "device", userCode: "ABCD-1234", verificationUri: "https://microsoft.com/devicelogin" } };
      default:
        return reply;
    }
  };
  const app = await open("../../../App.tsx", { modules, width: 1100, height: 800 });
  await app.waitFor("id:provider-m365");
  await app.press("id:provider-m365");
  const address = "lee@example.org";
  const accountId = "m365:" + address;
  const clientId = "abcdef00-1111-2222-3333-444444444444";
  await app.type("id:setup-address", address);
  await app.type("id:setup-client-id", clientId.toUpperCase());
  await app.press("id:setup-sign-in");
  await app.waitFor("text:Waiting for you to finish on the Microsoft page");
  expect(requests.find((r) => r.method === "m365.browserBegin")?.params).toEqual({ accountId, address, clientId, port: 9481 });
  expect(requests.some((r) => r.method === "m365.signInBegin")).toBe(false);
  await app.waitUntil(() => requests.some((r) => r.method === "m365.signInPoll" && r.params.requestId === requestId));
  await app.press("id:setup-cancel");
  await app.waitUntil(() => requests.some((r) => r.method === "m365.signOut"));
  expect(requests.find((r) => r.method === "m365.signOut")?.params).toEqual({ accountId, clientId });
  await app.press("id:setup-device-code");
  await app.waitFor("text:ABCD-1234");
  expect(requests.find((r) => r.method === "m365.signInBegin")?.params).toEqual({ accountId, address, clientId });
  await app.press("id:setup-cancel");

  // Completing a later attempt closes the form without cancelling the new grant.
  approved = true;
  await app.press("id:setup-sign-in");
  await app.waitUntil(() => requests.some((r) => r.method === "m365.verify" && r.params.accountId === accountId));
  await app.waitFor("id:setup-sign-in", { state: "gone" });
  expect(requests.filter((r) => r.method === "m365.signOut").length).toBe(1);
  const saves = requests.filter((r) => r.method === "accounts.save");
  expect(saves.length > 0).toBe(true);
  for (const save of saves) expect(JSON.stringify(save.params).includes("state=synthetic")).toBe(false);
});
