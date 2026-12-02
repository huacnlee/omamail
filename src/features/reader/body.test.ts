import { expect, test } from "nsh/test";
import { BODY_SIZE, bodyFontSize, bodyImageBox, readingMeasure } from "./Body";

test("the body's type follows Omarchy's base size and the zoom together", () => {
  expect(bodyFontSize(1)).toBe(BODY_SIZE);
  // Message text is 15 on 24 at base 14.
  expect(BODY_SIZE).toBe(15);
  expect(Math.round(BODY_SIZE * 1.6)).toBe(24);
  // A base already scaled (16), at 1x and 1.2x
  expect(bodyFontSize(1, 16)).toBe(16);
  expect(bodyFontSize(1.2, 16)).toBe(19);
  expect(bodyFontSize(0.1, 16)).toBe(7);
  // The reading column widens with the type.
  expect(readingMeasure(bodyFontSize(1, 16))).toBeGreaterThan(readingMeasure(bodyFontSize(1)));
});

test("a body picture is never laid out at no size", () => {
  // 60 x 30 PNG.
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADwAAAAeCAIAAAD/+uoYAAAAQUlEQVR4nO3OAQ0AIADDsPs3DTI2wpIK6M72HH5QWowflBbjB6XF+EFpMX5QWowflBbjB6XF+EFpMX5QWowflBbjB6XF+EFpMX5QWowf/JK+tyQBYpVCpq0AAAAASUVORK5CYII=";
  expect(bodyImageBox({ src: png })).toEqual({ width: 60, aspectRatio: 2 });
  expect(bodyImageBox({ src: png, width: 120 })).toEqual({ width: 120, aspectRatio: 2 });
  expect(bodyImageBox({ src: png, height: 15 })).toEqual({ width: 30, aspectRatio: 2 });
  expect(bodyImageBox({ src: png, width: 40, height: 40 })).toEqual({ width: 40, aspectRatio: 1 });
  // Wider than the column: narrowed here, so its height follows the column.
  expect(bodyImageBox({ src: png, width: 800, height: 600 }, 545.5)).toEqual({ width: 545, aspectRatio: 800 / 600 });
  expect(bodyImageBox({ src: png }, 40)).toEqual({ width: 40, aspectRatio: 2 });
  expect(bodyImageBox({ src: png, width: 120 }, 545)).toEqual({ width: 120, aspectRatio: 2 });
});
