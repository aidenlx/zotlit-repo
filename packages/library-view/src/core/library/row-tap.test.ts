import { expect, it } from "vitest";

import { answerRowTap } from "./row-tap.ts";

it.each([
  ["row", { touch: false, cardClosed: false }, "select"],
  ["row", { touch: false, cardClosed: true }, "select"],
  ["pdf-mark", { touch: false, cardClosed: true }, "select"],
  ["row", { touch: true, cardClosed: false }, "select"],
  ["row", { touch: true, cardClosed: true }, "select-and-show-card"],
  ["pdf-mark", { touch: true, cardClosed: false }, "open-pdf"],
  ["pdf-mark", { touch: true, cardClosed: true }, "open-pdf"],
] as const)("a tap on the %s with %o answers %s", (tap, place, answer) => {
  expect(answerRowTap(tap, place)).toBe(answer);
});
