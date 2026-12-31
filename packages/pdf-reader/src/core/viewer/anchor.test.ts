import type { Anchor, Sheet } from "#/core/viewer/anchor.ts";
import { describe, expect, it } from "vitest";

import { anchorAt, offsetIn, pointAt, targetOf } from "#/core/viewer/anchor.ts";

function sheet(rotation: 0 | 90 | 180 | 270, loaded = true): Sheet {
  const [x1, y1, x2, y2] = [100, 200, 700, 1000];
  const scale = 2;
  const shown = {
    0: (x: number, y: number) => [x - x1, y2 - y],
    90: (x: number, y: number) => [y - y1, x - x1],
    180: (x: number, y: number) => [x2 - x, y - y1],
    270: (x: number, y: number) => [y2 - y, x2 - x],
  }[rotation];
  const point = {
    0: (left: number, top: number) => [x1 + left, y2 - top],
    90: (left: number, top: number) => [x1 + top, y1 + left],
    180: (left: number, top: number) => [x2 - left, y1 + top],
    270: (left: number, top: number) => [x2 - top, y2 - left],
  }[rotation];
  const [width, height] =
    rotation % 180 === 0 ? [x2 - x1, y2 - y1] : [y2 - y1, x2 - x1];
  return {
    loaded,
    viewport: {
      width: width * scale,
      height: height * scale,
      rotation,
      convertToViewportPoint: (x, y) =>
        shown(x, y).map((value) => value * scale),
      convertToPdfPoint: (left, top) => point(left / scale, top / scale),
    },
  };
}

const xyz = (...parts: readonly (number | null)[]) =>
  targetOf(3, [null, { name: "XYZ" }, ...parts])!;

describe("a destination", () => {
  it.each([
    { rotation: 0, place: { left: 100, top: 400 } },
    { rotation: 90, place: { left: 1200, top: 100 } },
    { rotation: 180, place: { left: 1100, top: 1200 } },
    { rotation: 270, place: { left: 400, top: 1100 } },
  ] as const)(
    "lands on its point, and on the upper left edge for each part that it leaves out, on a page turned by $rotation degrees",
    ({ rotation, place }) => {
      const page = sheet(rotation);
      const quarter = rotation % 180 !== 0;
      expect(offsetIn(xyz(150, 800, null), page)).toEqual(place);
      expect(offsetIn(xyz(null, 800, null), page)).toEqual(
        quarter ? { ...place, top: 0 } : { ...place, left: 0 },
      );
      expect(offsetIn(xyz(null, null, null), page)).toEqual({
        left: 0,
        top: 0,
      });
    },
  );

  it("names the edges that its kind fits, and nothing for a kind that pdf.js does not know", () => {
    const page = sheet(180);
    const at = (name: string, ...parts: readonly number[]) => {
      const target = targetOf(3, [null, { name }, ...parts]);
      return target && offsetIn(target, page);
    };
    expect({
      Fit: at("Fit"),
      FitBH: at("FitBH", 800),
      top: at("FitBH", -1),
      FitV: at("FitV", 150),
      FitR: at("FitR", 150, 700, 250, 800),
      unknown: at("FitX", 150),
    }).toEqual({
      Fit: { left: 0, top: 0 },
      FitBH: { left: 0, top: 1200 },
      top: { left: 0, top: 0 },
      FitV: { left: 1100, top: 0 },
      FitR: { left: 900, top: 1000 },
      unknown: null,
    });
  });

  it("stays on its page when it names a point beside it", () => {
    expect(offsetIn(xyz(0, 1200, null), sheet(0))).toEqual({ left: 0, top: 0 });
    expect(offsetIn(xyz(100, 0, null), sheet(0))).toEqual({
      left: 0,
      top: 1599,
    });
  });
});

describe("a place that was read from the view", () => {
  it("comes back at another size of the page, also from the room above the page", () => {
    const page = sheet(90);
    const small: Sheet = {
      loaded: true,
      viewport: {
        ...page.viewport,
        convertToViewportPoint: (x, y) =>
          (page.viewport.convertToViewportPoint(x, y) as number[]).map(
            (value) => value / 2,
          ),
      },
    };
    const anchor = anchorAt(3, page, { left: 30, top: -40 });
    expect(offsetIn(anchor, page)).toEqual({ left: 30, top: -40 });
    expect(offsetIn(anchor, small)).toEqual({ left: 15, top: -20 });
  });

  it("keeps the share of a sheet whose page is not loaded", () => {
    const anchor = anchorAt(3, sheet(0, false), { left: 300, top: 400 });
    expect(offsetIn(anchor, sheet(90))).toEqual({ left: 400, top: 300 });
  });
});

describe("a page that is not loaded", () => {
  it("shows for a place outside of its sheet, and gives the place once it is loaded", () => {
    const kept: Anchor = { kind: "point", pageIndex: 3, left: 90, top: 1010 };
    expect(offsetIn(kept, sheet(0, false))).toEqual({ left: 0, top: 0 });
    expect(offsetIn(kept, sheet(0))).toEqual({ left: -20, top: -20 });
    expect(offsetIn({ ...kept, top: 0 }, sheet(0, false)).top).toBe(1599);
  });
});

it("gives the point of the PDF at the corner of the view", () => {
  expect(pointAt(3, sheet(180), { left: 1100, top: 1200 })).toEqual({
    kind: "point",
    pageIndex: 3,
    left: 150,
    top: 800,
  });
});
