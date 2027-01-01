// "Diagnose with AI..." in Settings, wired as the app ships it: the native
// helper first, then the clipboard. The helper is a stand-in, because the real
// one writes the state directory and opens a terminal where omarchy-agent is
// installed.
import { expect, open, test } from "nsh/test";
import { guardNative } from "../../testing/previewGuard";

for (const [outcome, notice] of [
  ["opened", "Opened the diagnosis in your AI agent."],
  ["absent", "Diagnosis copied. Paste it into your AI agent."],
] as const) {
  test(`Settings hands the diagnosis to the native helper (${outcome})`, async () => {
    const reports: string[] = [];
    const guard = guardNative({
      answers: {
        "Backend.request": (method: string): any =>
          method === "accounts.read"
            ? { result: { revision: "r1", registry: { version: 1, accounts: [], activeId: "" } } }
            : { result: null },
        "Backend.nextEvent": () => null,
        "Backend.shutdown": () => undefined,
        "Backend.readConfig": (name: string) => (name === "analytics.json" ? "false" : null),
        "Backend.writeConfig": () => undefined,
        "Diagnostics.openAgent": (report: string) => {
          reports.push(report);
          return outcome;
        },
      },
    });
    // Plain `open`, not `openGuarded`: with `--target` it refuses the
    // stand-ins and fails, rather than reaching the real helper.
    const app = await open("../../../App.tsx", { modules: guard.modules, width: 1280, height: 820 });
    await app.waitFor("status-bar");
    await app.press("label:Menu");
    await app.press("id:app-menu-settings");
    await app.waitFor("id:settings-diagnose");
    await app.press("id:settings-diagnose");
    await app.waitFor("text:" + notice);
    expect(reports.length).toBe(1);
    expect(reports[0]!.startsWith("Omamail diagnostics\n")).toBe(true);
    // Only the fallback copies: the same report, with instructions to paste.
    const copied = app.clipboard();
    if (outcome === "absent") {
      expect(copied).toContain(reports[0]!.trim());
      expect(copied).toContain("read-only investigation");
    } else {
      expect(copied).toBe(null);
    }
    guard.assertNoCalls();
  });
}
