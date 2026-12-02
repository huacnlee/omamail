import { expect, test } from "nsh/test";
import { assertGuarded, openGuarded } from "../../testing/previewGuard";

test("reader invitation and agent clocks follow a live hour-cycle change at narrow widths", async () => {
  const { app, guard } = await openGuarded("./fixtures/ClockCards.tsx", {
    width: 360, height: 800, locale: "en-US", localeSettings: { hourCycle: "h12", timeZone: "America/New_York" },
  });
  await app.waitFor("text:Late meeting");
  expect(app.shows("text:Thu, Oct 22, 2026 · 11:30 PM – Fri, Oct 23, 2026 12:15 AM (Example/Clock) · 45 min")).toBe(true);
  await app.press("id:suggestionHeader");
  const year = new Date().getFullYear() === 2026 ? "" : " 2026";
  expect(app.shows("text:Thu 22 Oct" + year + ", 11:30 PM – Fri 23 Oct" + year + ", 12:15 AM")).toBe(true);
  expect(app.shows("text:Original notes say 23:30.")).toBe(true);
  for (const selector of ["id:invite-when", "id:suggestion-when-clock:0"]) {
    const bounds = app.layout(selector);
    expect(bounds !== null && !bounds.clipped).toBe(true);
  }
  await app.setLocaleSettings({ hourCycle: "h23" });
  expect(app.shows("text:Thu, Oct 22, 2026 · 23:30 – Fri, Oct 23, 2026 00:15 (Example/Clock) · 45 min")).toBe(true);
  expect(app.shows("text:Thu 22 Oct" + year + ", 23:30 – Fri 23 Oct" + year + ", 00:15")).toBe(true);
  expect(app.shows("text:Original notes say 23:30.")).toBe(true);
  assertGuarded(guard);
});
