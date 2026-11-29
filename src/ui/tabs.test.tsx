// A tab with no suffix keeps its label centred: the suffix's slot (and the
// gap before it) is drawn only when there is a suffix.
import { expect, open, test } from "nsh/test";

test("a tab's label sits in the middle of the tab when nothing follows it", async () => {
  const app = await open("./fixtures/TabsApp.tsx", { width: 600, height: 200 });
  await app.waitFor("id:tab-starred");
  for (const [id, label] of [["tab-inbox", "Inbox"], ["tab-starred", "Starred"]]) {
    const tab = app.layout(`id:${id}`)!;
    const text = app.layout(`id:${id} >> text:${label}`)!;
    const offset = text.x + text.width / 2 - (tab.x + tab.width / 2);
    // Within a point: each segment draws its left hairline, and layout rounds.
    expect(Math.abs(offset) <= 1).toBe(true);
  }
});
