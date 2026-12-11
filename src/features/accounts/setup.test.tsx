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
      "Backend.request": (method: string, params: any) => {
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
      "Backend.readProxy": () => ({ proxy: "", legacyGmailProxy: false }),
      "Backend.readConfig": (name: string) => name === "analytics.json" ? "false" : null,
      "Backend.writeConfig": () => undefined,
      "Backend.writeAnalyticsConsent": (_allowed: boolean): void => {},
    },
  };
}

test("General can save the proxy before the first mailbox is added", async () => {
  const requests: Request[] = [];
  const modules = backend(requests);
  const native: Record<string, (...args: any[]) => any> = modules["omamail-native"];
  const saves: string[] = [];
  native["Backend.readProxy"] = () => ({ proxy: "", legacyGmailProxy: false });
  native["Backend.saveProxy"] = (value: string) => { saves.push(value); return value; };
  const app = await open("../../../App.tsx", { modules, platform: "linux" });
  await app.waitFor("id:provider-gmail");
  await app.keyboard.press("ctrl+,");
  await app.waitFor("id:settings-proxy");
  await app.type("id:settings-proxy", "http://127.0.0.1:7890");
  await app.press("id:settings-save-proxy");
  await app.waitUntil(() => saves.length === 1);
  expect(saves).toEqual(["http://127.0.0.1:7890"]);
  expect(requests.some((r) => r.method === "accounts.save" || r.method === "auth.begin")).toBe(false);
});

test("Gmail setup uses the chosen route before sign-in and saves it on the verified mailbox", async () => {
  const requests: Request[] = [];
  const modules = backend(requests);
  const native: Record<string, (...args: any[]) => any> = modules["omamail-native"];
  const request = native["Backend.request"];
  let address = "";
  let begin: any;
  native["Backend.readProxy"] = () => ({ proxy: address, legacyGmailProxy: false });
  native["Backend.saveProxy"] = (value: string) => (address = value);
  native["Backend.request"] = (method: string, params: any) => {
    if (method === "auth.builtinClient") return { result: { clientId: "123-test.apps.googleusercontent.com" } };
    if (method === "auth.begin") {
      begin = params;
      return { result: { id: "fixture-flow", url: "https://accounts.google.com/" } };
    }
    if (method === "auth.poll") return { result: {
      status: 200, body: JSON.stringify({ access_token: "synthetic", scope: begin.scopes.join(" ") }),
      profile: { emailAddress: "test@example.org" },
    } };
    return request(method, params);
  };
  const app = await open("../../../App.tsx", { modules, platform: "linux" });
  await app.press("id:provider-gmail");
  await app.waitFor("id:gmail-use-proxy");
  await app.waitUntil(() => app.accessibility("id:gmail-sign-in")?.disabled === false);
  expect(app.accessibility("id:gmail-use-proxy")?.checked).toBe("false");
  await app.press("id:gmail-use-proxy");
  expect(app.accessibility("id:gmail-sign-in")?.disabled).toBe(true);
  await app.press("id:gmail-setup-proxy");
  await app.waitFor("id:settings-proxy");
  await app.type("id:settings-proxy", "http://127.0.0.1:7890");
  await app.press("id:settings-save-proxy");
  await app.waitFor("text:http://127.0.0.1:7890");
  await app.press("id:gmail-sign-in");
  await app.waitUntil(() => requests.some(r => r.method === "accounts.save" &&
    r.params.registry.accounts.some((a: any) => a.id === "test@example.org" && a.useProxy === true)));
  expect(begin.useProxy).toBe(true);
  await app.waitFor("id:setup-gmail", { state: "gone" });
  await app.keyboard.press("ctrl+,");
  await app.waitFor("id:settings-mailbox-edit-test@example.org");
  await app.press("id:settings-mailbox-edit-test@example.org");
  await app.waitFor("id:gmail-use-proxy");
  expect(app.accessibility("id:gmail-use-proxy")?.checked).toBe("true");
  await app.press("id:gmail-use-proxy");
  await app.waitUntil(() => requests.some(r => r.method === "accounts.save" &&
    r.params.registry.accounts.some((a: any) => a.id === "test@example.org" && a.useProxy === false)));
});

test("an invalid mailbox proxy selection blocks sign-in until explicitly repaired", async () => {
  const requests: Request[] = [];
  const modules = backend(requests);
  const native: Record<string, (...args: any[]) => any> = modules["omamail-native"];
  const original = native["Backend.request"];
  native["Backend.request"] = (method: string, params: any) => {
    if (method === "auth.builtinClient") return { result: { clientId: "123-test.apps.googleusercontent.com" } };
    if (method === "auth.token") return { error: { code: -32000, message: "gmail_proxy_choice_invalid" } };
    if (method === "accounts.read") return { result: { revision: "initial", registry: {
      version: 1, activeId: "test@example.org",
      accounts: [{ email: "test@example.org", provider: "gmail", useProxy: "bad" }],
    } } };
    return original(method, params);
  };
  const app = await open("../../../App.tsx", { modules, platform: "linux" });
  await app.keyboard.press("ctrl+,");
  await app.waitFor("id:settings-mailbox-edit-test@example.org");
  await app.press("id:settings-mailbox-edit-test@example.org");
  await app.waitFor("text:Connect directly");
  expect(app.accessibility("id:gmail-sign-in")?.disabled).toBe(true);
  expect(requests.some(r => r.method === "auth.begin")).toBe(false);
  await app.press("text:Connect directly");
  await app.waitUntil(() => requests.some(r => r.method === "accounts.save" && r.params.registry.accounts[0]?.useProxy === false));
  await app.waitUntil(() => app.accessibility("id:gmail-sign-in")?.disabled === false);
});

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
  expect(app.shows("id:gmail-use-proxy")).toBe(false);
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
  native["Backend.request"] = (method: string, params: any) =>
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
