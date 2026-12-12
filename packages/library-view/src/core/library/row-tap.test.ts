import { expect, it } from "vitest";

import type { RowTap, RowTapAnswer } from "./row-tap.ts";
import { answerRowTap } from "./row-tap.ts";

const LAYOUTS = {
  "phone, card under the list": { touch: true, card: "sheet" },
  "tablet, card beside the list": { touch: true, card: "beside" },
  "desktop, card beside the list": { touch: false, card: "beside" },
} as const;

const answers = (
  layout: keyof typeof LAYOUTS,
  rows: readonly (readonly [boolean, RowTap, RowTapAnswer])[],
) =>
  rows.map(([cardClosed, tap, answer]) => ({
    layout,
    cardClosed,
    tap,
    answer,
  }));

it.each([
  ...answers("phone, card under the list", [
    [true, "row", "select-and-show-card"],
    [false, "row", "select"],
    [true, "pdf-mark", "open-pdf"],
    [false, "pdf-mark", "open-pdf"],
  ]),
  ...answers("tablet, card beside the list", [
    [true, "row", "select"],
    [false, "row", "select"],
    [true, "pdf-mark", "open-pdf"],
    [false, "pdf-mark", "open-pdf"],
  ]),
  ...answers("desktop, card beside the list", [
    [true, "row", "select"],
    [false, "row", "select"],
    [true, "pdf-mark", "select"],
    [false, "pdf-mark", "select"],
  ]),
])(
  "on a $layout, with the card closed: $cardClosed, a tap on the $tap answers $answer",
  ({ layout, cardClosed, tap, answer }) => {
    expect(answerRowTap(tap, { ...LAYOUTS[layout], cardClosed })).toBe(answer);
  },
);
