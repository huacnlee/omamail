// The hues of Apple's look (docs/DESIGN.md, "Color for kinds"): ten colors of
// one weight for what has a kind and no state of its own, a mailbox, a page of
// Settings, a label, a person. A hue names which one it is and never how it is
// doing: unread, errors and the selection keep their own roles.
export const HUES = ["blue", "cyan", "mint", "lime", "amber", "orange", "rose", "magenta", "violet", "slate"] as const;
export type Hue = (typeof HUES)[number];

/** Each hue as a text color, which also tints an icon. */
export const HUE_TEXT: Record<Hue, string> = {
  blue: "text-hue-blue", cyan: "text-hue-cyan", mint: "text-hue-mint", lime: "text-hue-lime", amber: "text-hue-amber",
  orange: "text-hue-orange", rose: "text-hue-rose", magenta: "text-hue-magenta", violet: "text-hue-violet", slate: "text-hue-slate",
};

/** Each hue as a wash, the ground of an avatar's letter. */
export const HUE_WASH: Record<Hue, string> = {
  blue: "bg-hue-blue/12 dark:bg-hue-blue/20", cyan: "bg-hue-cyan/12 dark:bg-hue-cyan/20", mint: "bg-hue-mint/12 dark:bg-hue-mint/20",
  lime: "bg-hue-lime/12 dark:bg-hue-lime/20", amber: "bg-hue-amber/12 dark:bg-hue-amber/20", orange: "bg-hue-orange/12 dark:bg-hue-orange/20",
  rose: "bg-hue-rose/12 dark:bg-hue-rose/20", magenta: "bg-hue-magenta/12 dark:bg-hue-magenta/20", violet: "bg-hue-violet/12 dark:bg-hue-violet/20",
  slate: "bg-hue-slate/12 dark:bg-hue-slate/20",
};

/**
 * The hue of a person or a label, from an address or a name: the same one every
 * time, whatever its case. Slate is left out, as it reads as no color at all.
 */
export function hueOf(seed: string): Hue {
  // FNV-1a.
  let hash = 2166136261;
  for (const char of seed.trim().toLowerCase()) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return HUES[(hash >>> 0) % (HUES.length - 1)]!;
}
