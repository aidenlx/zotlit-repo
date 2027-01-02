import { expect, it } from "vitest";

import { beside, lineAt } from "./beside.ts";
import type { Sides } from "./free-area.ts";

const room = { left: 0, top: 0, right: 600, bottom: 400 };
const button = { width: 110, height: 36 };
const line = (left: number, top: number, width = 200) => ({
  left,
  top,
  right: left + width,
  bottom: top + 14,
});
const place = (target: Sides, text: Sides[] = [], avoid: Sides[] = []) =>
  beside({ target, text, avoid, room, button }).box;

it("keeps the button inside the pane at each corner and clear of the target", () => {
  for (const left of [0, 400])
    for (const top of [0, 386]) {
      const target = line(left, top);
      const box = place(target)!;
      expect(box.left).toBeGreaterThanOrEqual(8);
      expect(box.right).toBeLessThanOrEqual(592);
      expect(box.top).toBeGreaterThanOrEqual(8);
      expect(box.bottom).toBeLessThanOrEqual(392);
      expect(
        box.left >= target.right ||
          box.right <= target.left ||
          box.top >= target.bottom ||
          box.bottom <= target.top,
      ).toBe(true);
    }
});

it("finds the linked line in either column without joining across the gutter", () => {
  const text = [line(20, 90, 70), line(94, 90, 130), line(300, 90)];
  expect(lineAt({ left: 65, top: 88 }, text)).toEqual(line(20, 90, 204));
  expect(lineAt({ left: 308, top: 90 }, text)).toEqual(text[2]);
  expect(place(text[2]!)!.top).toBeGreaterThanOrEqual(104);
});

it("uses the page point on an empty page and stays off screen with its target", () => {
  const point = lineAt({ left: 0, top: 0 }, []);
  expect(place(point)).toMatchObject({ left: 8, top: 8 });
  expect(place(line(20, -15))).toBeNull();
});

it("leaves the next lines clear even when the rail covers the end of the target", () => {
  const target = line(60, 120, 410);
  const next = [line(60, 148, 410), line(60, 166, 410)];
  const above = Array.from({ length: 6 }, (_, i) => line(0, 5 + i * 18, 470));
  const rail = { left: 475, top: 0, right: 600, bottom: 400 };
  const box = beside({
    target,
    text: [...above, ...next],
    avoid: [rail],
    button,
    room: { ...room, bottom: 185 },
  }).box!;
  expect(box.right).toBeLessThanOrEqual(475);
  expect(box.bottom).toBeLessThanOrEqual(120);
});

it("prefers the end of a short line until it would cover more text", () => {
  const target = line(100, 100, 80);
  expect(place(target)!.left).toBeGreaterThan(180);
  const box = place(target, [line(185, 82, 135)])!;
  expect(box.top).toBeGreaterThanOrEqual(target.bottom);
});
