import { formatTime, type HourCycle } from "../../mail/calendar/format";

/** A typed clock to the editor's canonical HH:mm. The existing 24-hour
 * syntax stays valid; a 12-hour clock needs an explicit AM or PM. */
export function parseTimeInput(value: string): string | null {
  const text = value.trim();
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) return text;
  const match = /^(0?[1-9]|1[0-2]):([0-5]\d)\s*(AM|PM)$/i.exec(text);
  if (!match) return null;
  const hour = Number(match[1]) % 12 + (match[3].toUpperCase() === "PM" ? 12 : 0);
  return String(hour).padStart(2, "0") + ":" + match[2];
}

/** Only valid canonical times are formatted. An incomplete edit stays
 * visible, and never becomes a different valid time through Date rollover. */
export function displayTimeInput(value: string, cycle: HourCycle): string {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return value;
  const [hour, minute] = value.split(":").map(Number);
  return formatTime(new Date(Date.UTC(2000, 0, 1, hour, minute)), cycle, true);
}
