import { expect, it } from "vitest";

import { freeArea } from "#/core/shell/free-area.ts";

const NONE = { left: 0, top: 0, right: 0, bottom: 0 };
const PHONE = {
  paper: { left: 0, top: 90, right: 390, bottom: 844 },
  window: { width: 390, height: 844 },
  covered: NONE,
  docked: NONE,
};

it("is the paper when nothing covers it", () => {
  expect(freeArea(PHONE)).toEqual(PHONE.paper);
});

it("ends above the keyboard, and counts a part that the paper does not reach only once", () => {
  const covered = { ...NONE, bottom: 336 };
  expect(freeArea({ ...PHONE, covered }).bottom).toBe(508);
  const shorter = { ...PHONE.paper, bottom: 508 };
  expect(freeArea({ ...PHONE, paper: shorter, covered }).bottom).toBe(508);
});

it("ends beside a docked panel and inside the safe area of a phone on its side", () => {
  const area = freeArea({
    paper: { left: 0, top: 40, right: 844, bottom: 390 },
    window: { width: 844, height: 390 },
    covered: { left: 47, top: 0, right: 47, bottom: 21 },
    docked: { ...NONE, left: 280 },
  });
  expect(area).toEqual({ left: 280, top: 40, right: 797, bottom: 369 });
});

it("has no negative size when all of the paper is covered", () => {
  const covered = { ...NONE, bottom: 800 };
  const area = freeArea({ ...PHONE, covered });
  expect(area.bottom).toBe(area.top);
});
