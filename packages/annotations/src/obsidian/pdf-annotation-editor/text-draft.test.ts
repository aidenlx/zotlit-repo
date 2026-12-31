import { expect, it } from "vitest";

import { freeTextLines } from "./free-text-layout.ts";
import type { PdfRect } from "./geometry-edit.ts";
import { textDraftBox } from "./text-draft.ts";

import { viewport } from "#__fixtures__/pdf-annotation-editor.ts";

const measure = (text: string, fontSize: number) =>
  (text.length * fontSize) / 2;

it("wraps the draft at the same box width as the saved text", () => {
  const box: PdfRect = [100, 698, 119.5, 710];
  const { width } = textDraftBox(
    { viewport: viewport() },
    { box, fontSize: 10 },
  );
  const lines = (at: number) =>
    freeTextLines("aa b", at, { fontSize: 10, measure });

  expect(width).toBe(19.5);
  expect(lines(width)).toEqual(lines(box[2] - box[0]));
});

it("scales the draft to its PDF box and font size at double-size user units", () => {
  const page = viewport({ box: [24, 36, 588, 756], scale: 3, userUnit: 2 });
  const { width, height, fontSize, scale } = textDraftBox(
    { viewport: page },
    { box: [100, 660, 200, 700], fontSize: 10 },
  );

  expect([width, height, fontSize].map((value) => value * scale)).toEqual([
    600, 240, 60,
  ]);
});
