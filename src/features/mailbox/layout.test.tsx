// The sidebar's lanes at the default width (184pt) at base 14 and 16
// (docs/DESIGN.md "NSH mailbox sidebar"): a nine-letter label at depth 1
// keeps its whole name, one depth is one 12pt step, and every count ends on
// the same right edge. On the offline preview: synthetic labels, no backend.
import { expect, test } from "nsh/test";
import { assertGuarded, openGuarded } from "../../testing/previewGuard";

async function preview(base: number) {
  const { app, guard } = await openGuarded("./fixtures/PreviewApp.tsx", { width: 560, height: 640, platform: "linux" });
  await app.waitFor("id:label-Clients/Northwind");
  if (base === 16) {
    const before = app.layout("id:mailbox-sidebar")!.width;
    await app.press("id:base-16");
    await app.waitUntil(() => app.layout("id:mailbox-sidebar")!.width > before);
  }
  return { app, guard, name: app.layout("id:label-Clients/Northwind >> text:Northwind")! };
}

test("deep unread folders can still fold at minimum width", async () => {
  const { app, guard } = await openGuarded("./fixtures/PreviewApp.tsx", { width: 560, height: 960, platform: "linux" });
  const path = "Projects/2026/Launch/US/West/Team/Tasks";
  await app.waitFor(`id:label-${path}/Open`);
  await app.press("id:narrow");
  await app.waitUntil(() => app.layout("id:mailbox-sidebar")!.width <= 140);
  const row = app.layout(`id:label-${path}`)!;
  const fold = app.layout(`id:fold-${path}`)!;
  expect(fold.x + fold.width).toBeLessThanOrEqual(row.x + row.width);
  await app.press(`id:fold-${path}`);
  await app.waitFor(`id:label-${path}/Open`, { state: "gone" });
  assertGuarded(guard);
});

for (const base of [14, 16]) {
  test(`a nine-letter label at depth 1 keeps its whole name, base ${base}`, async () => {
    const { app, guard, name } = await preview(base);
    expect(name.width).toBeGreaterThanOrEqual(app.layout("id:probe-northwind")!.width);
    assertGuarded(guard);
  });

  test(`one depth is one step and counts share a right edge, base ${base}`, async () => {
    const { app, guard, name } = await preview(base);
    const step = (12 * base) / 14;
    expect(Math.abs(name.x - app.layout("id:label-Clients >> text:Clients")!.x - step)).toBeLessThan(1);
    const right = (id: string) => {
      const c = app.layout(`id:${id}-count`)!;
      return c.x + c.width;
    };
    expect(right("label-Clients/Northwind")).toBe(right("label-Clients"));
    expect(right("label-Travel")).toBe(right("label-Clients"));
    const parent = app.layout("id:label-Clients-count")!;
    const triple = app.layout("id:label-Travel-count")!;
    expect(triple.width).toBe(parent.width);
    const fold = app.layout("id:fold-Clients")!;
    const row = app.layout("id:label-Clients")!;
    expect(Math.abs(row.x + row.width - (fold.x + fold.width / 2) - row.height / 2)).toBeLessThan(1);
    // The name never runs under the count.
    expect(name.x + name.width).toBeLessThanOrEqual(app.layout("id:label-Clients/Northwind-count")!.x);
    assertGuarded(guard);
  });
}
