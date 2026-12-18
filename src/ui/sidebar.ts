// Base points, before the window's text scale. The rail is one square row.
const pad = 6, row = 32, icon = 16, gap = 8;
const spine = pad + row / 2;
export const NAV = {
  pad, row, icon, gap, spine,
  rail: 2 * spine,
  inset: (row - icon) / 2,
  count: row - 2,
};
