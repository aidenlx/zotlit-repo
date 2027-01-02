import { expect, it } from "vitest";

import { OPS } from "@zotlit/pdfjs/lib";

import { columnScale, columnStep, readingColumns } from "./columns.ts";

function group(x: number, width = 230, { count = 34, top = 710 } = {}) {
  return {
    along: [x, x + width] as const,
    across: [top - count * 18, top] as const,
    vertical: false,
    lines: Array.from({ length: count }, () => ({
      along: [x, x + width] as const,
    })),
  };
}

const left = group(60);
const right = group(310);
const page = { view: [0, 0, 600, 800], rotate: 0 };
const text = { fnArray: [OPS.showText], argsArray: [[]] };
const two = [left, right];

it("ignores a running head and folio but keeps a heading in the body whole", async () => {
  const head = group(60, 480, { count: 1, top: 765 });
  const number = group(295, 10, { count: 1, top: 50 });
  expect(
    await readingColumns(page, [head, ...two, number], async () => text),
  ).toHaveLength(2);
  expect(
    await readingColumns(
      page,
      [group(190, 220, { count: 1 }), ...two],
      async () => text,
    ),
  ).toBeNull();
});

it("keeps a single column and short side notes at page width without reading images", async () => {
  const read = async () => {
    throw Error("unexpected read");
  };
  expect(await readingColumns(page, [left], read)).toBeNull();
  expect(
    await readingColumns(page, [left, group(310, 230, { count: 7 })], read),
  ).toBeNull();
});

it("rejects a photo spanning the gutter inside a translated form", async () => {
  const photo = (offset: number) =>
    readingColumns(page, two, async () => ({
      fnArray: [
        OPS.paintFormXObjectBegin,
        OPS.transform,
        OPS.paintImageXObject,
        OPS.paintFormXObjectEnd,
      ],
      argsArray: [[[1, 0, 0, 1, offset, 0]], [200, 0, 0, 100, 60, 110], [], []],
    }));
  expect(await photo(0)).toHaveLength(2);
  expect(await photo(100)).toBeNull();
});

it("keeps a table rule between the columns intact", async () => {
  expect(
    await readingColumns(page, two, async () => ({
      fnArray: [OPS.constructPath],
      argsArray: [[OPS.stroke, [], [70, 400, 520, 400]]],
    })),
  ).toBeNull();
});

it("fits the column and both margins as the pane changes", () => {
  expect(columnScale(328, 230, 1)).toBeCloseTo(1);
  expect(columnScale(984, 230, 1)).toBeCloseTo(3);
});

it("keeps the same zoom across equal columns with PDF coordinate rounding", () => {
  const leftScale = columnScale(328, 288.6378000000003 - 48, 1);
  expect(columnScale(328, 547.2756 - 306.6378, 1)).toBe(leftScale);
  expect(columnScale(328, 241, 1)).toBeLessThan(leftScale);
});

it("steps over a full-width page in either direction and stops at the document ends", () => {
  expect(columnStep({ pageIndex: 0, side: 0 }, -1, 3)).toBeNull();
  expect(columnStep({ pageIndex: 0, side: 0 }, 1, 3)).toEqual({
    pageIndex: 0,
    side: 1,
  });
  expect(columnStep({ pageIndex: 0, side: 1 }, 1, 3)).toEqual({
    pageIndex: 1,
    side: 0,
  });
  expect(columnStep({ pageIndex: 1, side: null }, -1, 3)).toEqual({
    pageIndex: 0,
    side: 1,
  });
  expect(columnStep({ pageIndex: 2, side: 1 }, 1, 3)).toBeNull();
});
