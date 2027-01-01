import { describe, expect, it } from "vitest";

import { fieldScrollDelta } from "./field-scroll-delta.ts";

describe("fieldScrollDelta", () => {
  const room = { top: 100, bottom: 200 };

  it.each([
    ["leaves a field that shows", { top: 120, bottom: 150 }, 0],
    [
      "shows a field that the keyboard half covers",
      { top: 185, bottom: 215 },
      15,
    ],
    [
      "shows a field that the header half covers",
      { top: 85, bottom: 115 },
      -15,
    ],
  ])("%s", (_, field, scroll) => {
    expect(fieldScrollDelta({ field, room })).toBe(scroll);
  });

  describe("a field higher than the room", () => {
    const field = { top: 60, bottom: 260 };

    it.each([
      ["leaves a caret that shows", { top: 140, bottom: 160 }, 0],
      ["shows a caret under the header", { top: 90, bottom: 110 }, -10],
      ["shows a caret behind the keyboard", { top: 230, bottom: 250 }, 50],
    ])("%s", (_, caret, scroll) => {
      expect(fieldScrollDelta({ field, caret, room })).toBe(scroll);
    });

    it.each([
      ["leaves a field that covers the room", field, 0],
      [
        "shows the end of a field when that is nearer",
        { top: -40, bottom: 160 },
        -40,
      ],
      [
        "shows the start of a field when that is nearer",
        { top: 150, bottom: 350 },
        50,
      ],
    ])("with no caret to read, %s", (_, field, scroll) => {
      expect(fieldScrollDelta({ field, room })).toBe(scroll);
    });
  });
});
