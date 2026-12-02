import { expect, open, test } from "nsh/test";

for (const [locale, date, firstCycle, firstClock, secondCycle, secondClock, defaultClock] of [
  ["en-US", "10/22/2026", "h23", "15:05:07", "h12", "3:05:07 PM", "3:05:07 PM"],
  ["en-GB", "22/10/2026", "h12", "3:05:07 PM", "h23", "15:05:07", "15:05:07"],
] as const) {
  test(`agent history respects the system override and preserves date order and seconds (${locale})`, async () => {
    const app = await open("./fixtures/HistoryClock.tsx", {
      locale, localeSettings: { hourCycle: firstCycle, timeZone: "America/New_York" },
    });
    expect(app.shows("text:" + date + ", " + firstClock)).toBe(true);
    expect(app.shows("label:" + date + ", " + firstClock + " · Synthetic conversation")).toBe(true);
    expect(app.shows("text:Default " + date + ", " + defaultClock)).toBe(true);
    await app.setLocaleSettings({ hourCycle: secondCycle });
    expect(app.shows("text:" + date + ", " + secondClock)).toBe(true);
    expect(app.shows("label:" + date + ", " + secondClock + " · Synthetic conversation")).toBe(true);
    expect(app.shows("text:Default " + date + ", " + defaultClock)).toBe(true);
  });
}
