// A launch opens the view chosen before the last quit (#534): "All mailboxes"
// or the account picked, kept as 0.12 kept them (the `unifiedMailboxes`
// setting and the registry's active account), and a 0.12 install's imported
// setting decides the first launch. Each `launch` is a new process on the
// storage and registry the previous one left; synthetic accounts only.
import { expect, open, test } from "nsh/test";

const JANE = "imap:jane@example.org";
const SAM = "imap:sam@example.net";

function account(email: string) {
  return { id: "imap:" + email, provider: "imap", email, imap: { host: "imap.example.org", port: 993, smtpHost: "smtp.example.org", smtpPort: 465, username: email } };
}

/** What outlives a process: the app's storage, the registry, the config files. */
interface Disk {
  storage: Record<string, string>;
  registry: { version: number; activeId: string; accounts: unknown[] };
  files: Record<string, string>;
  revision: number;
}

function disk(files: Record<string, string> = {}): Disk {
  return { storage: {}, registry: { version: 1, activeId: JANE, accounts: [account("jane@example.org"), account("sam@example.net")] }, files, revision: 1 };
}

async function launch(d: Disk) {
  const modules = {
    "omamail-native": {
      "Backend.request": (method: string, params: any): any => {
        if (method === "accounts.read") return { result: { revision: "r" + d.revision, registry: d.registry } };
        if (method === "accounts.save") {
          d.registry = JSON.parse(JSON.stringify(params.registry));
          d.revision += 1;
          return { result: { revision: "r" + d.revision } };
        }
        return { error: { code: -32601, message: "stand-in" } };
      },
      "Backend.nextEvent": () => null,
      "Backend.shutdown": () => undefined,
      "Backend.os": () => "linux",
      // Read at once, so a value: every file reads as this text.
      "Backend.readConfig": d.files["window.json"] ?? null,
      "Backend.writeConfig": (name: string, text: string) => {
        d.files[name] = text;
      },
    },
  };
  const app = await open("./fixtures/LaunchViewApp.tsx", { modules, storage: { ...d.storage }, width: 600, height: 500, platform: "linux" });
  await app.waitFor("id:open-view");
  return app;
}

type App = Awaited<ReturnType<typeof launch>>;

async function opened(app: App, view: string) {
  await app.waitFor("text:view " + view);
}

function storedUnified(app: App): unknown {
  try {
    return JSON.parse(app.storage()["omamail.settings"] ?? "{}").unifiedMailboxes;
  } catch {
    return undefined;
  }
}

async function choose(app: App, row: string) {
  await app.press("id:open-switcher");
  await app.waitFor("id:" + row);
  await app.press("id:" + row);
  await app.waitFor("id:account-switcher-field", { state: "gone" });
}

test("a launch reopens All mailboxes or the account chosen before quitting", async () => {
  const d = disk();
  // A new install opens the registry's active account.
  const first = await launch(d);
  await opened(first, JANE);

  await choose(first, "account-row-unified");
  await opened(first, "unified");
  await first.waitUntil(() => storedUnified(first) === true);
  d.storage = first.storage();

  const second = await launch(d);
  await opened(second, "unified");
  // The second row is the second account (the first is All mailboxes).
  await choose(second, "account-row-2");
  await opened(second, SAM);
  await second.waitUntil(() => storedUnified(second) === false && d.registry.activeId === SAM);
  d.storage = second.storage();

  const third = await launch(d);
  await opened(third, SAM);
});

// 0.12 kept the combined view in this setting, and 0.13 imported it with the
// rest (the plugin export's normalization is settings/model.test.ts's) but
// never read it: an upgraded install opens as 0.12 left it.
test("an upgraded install's Unified mailboxes setting decides the first launch", async () => {
  const stored = (on: boolean) => {
    const d = disk();
    d.storage = { "omamail.settings": JSON.stringify({ unifiedMailboxes: on }) };
    return d;
  };
  const on = await launch(stored(true));
  await opened(on, "unified");
  const off = await launch(stored(false));
  await opened(off, JANE);
});
