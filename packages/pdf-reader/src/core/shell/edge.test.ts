import type { BarPlace, BarRoom, Edge } from "#/core/shell/edge.ts";
import { describe, expect, it } from "vitest";

import {
  cornerOf,
  EDGES,
  FIRST_PLACE,
  isUpright,
  landingPlace,
  placeOn,
  sizeAt,
} from "#/core/shell/edge.ts";

const BAR = { length: 280, thickness: 40 };
const ROOM: BarRoom = {
  width: 900,
  height: 700,
  rail: { left: 846, top: 560, right: 884, bottom: 688 },
};
const TOO_LOW_FOR_UPRIGHT_ABOVE_RAIL: BarRoom = {
  width: 900,
  height: 300,
  rail: { left: 846, top: 160, right: 884, bottom: 288 },
};

const boxAt = (place: BarPlace, room: BarRoom) => {
  const { left, top } = cornerOf(place, BAR, room);
  const { width, height } = sizeAt(place.edge, BAR, room);
  return { left, top, right: left + width, bottom: top + height };
};

describe("the place of the bar", () => {
  it("is first at the lower edge, beside the buttons at the lower right", () => {
    expect(boxAt(FIRST_PLACE, ROOM)).toMatchObject({ right: 838, bottom: 688 });
  });

  it.each([
    ["top", { left: 12, top: 12 }, { left: 604, top: 12 }],
    ["bottom", { left: 12, top: 648 }, { left: 558, top: 648 }],
    ["left", { left: 12, top: 12 }, { left: 12, top: 408 }],
    ["right", { left: 844, top: 12 }, { left: 844, top: 272 }],
  ] satisfies [Edge, object, object][])(
    "goes along the %s edge from one end to the other",
    (edge, first, last) => {
      expect(cornerOf({ edge, fractionAlongEdge: 0 }, BAR, ROOM)).toEqual(
        first,
      );
      expect(cornerOf({ edge, fractionAlongEdge: 1 }, BAR, ROOM)).toEqual(last);
    },
  );

  it("never covers the rail, also in a low pane", () => {
    for (const room of [ROOM, TOO_LOW_FOR_UPRIGHT_ABOVE_RAIL]) {
      const rail = room.rail!;
      for (const edge of EDGES) {
        for (const fractionAlongEdge of [0, 0.25, 0.5, 0.75, 1]) {
          const box = boxAt({ edge, fractionAlongEdge }, room);
          expect(
            box.right <= rail.left - 8 || box.bottom <= rail.top - 8,
            `${edge} ${fractionAlongEdge} in ${room.height} px`,
          ).toBe(true);
        }
      }
    }
  });

  it("is shorter where the pane has no room for all its tools", () => {
    expect(sizeAt("left", BAR, TOO_LOW_FOR_UPRIGHT_ABOVE_RAIL)).toEqual({
      width: 40,
      height: 276,
    });
    const small = { width: 200, height: 120, rail: null };
    for (const edge of EDGES)
      expect(boxAt({ edge, fractionAlongEdge: 1 }, small)).toMatchObject(
        isUpright(edge) ? { top: 12, bottom: 108 } : { left: 12, right: 188 },
      );
  });
});

describe("the pull", () => {
  const at = (left: number, top: number, now: Edge = "bottom") =>
    landingPlace({ left, top }, { now, bar: BAR, room: ROOM });

  it.each([
    ["top", 450, 30],
    ["bottom", 450, 680],
    ["left", 20, 350],
    ["right", 880, 350],
  ] satisfies [Edge, number, number][])(
    "goes to the %s edge when the hand is near it",
    (edge, left, top) => {
      const now = edge === "bottom" ? "top" : "bottom";
      expect(at(left, top, now).edge).toBe(edge);
    },
  );

  it("leaves an edge only when another one is more than 24 px nearer", () => {
    expect(at(276, 400).edge).toBe("bottom");
    expect(at(275, 400).edge).toBe("left");
    expect(at(324, 400, "left").edge).toBe("left");
    expect(at(325, 400, "left").edge).toBe("bottom");
  });

  it("puts the middle of the bar at the hand, and stops at the ends", () => {
    const place = at(425, 690);
    expect(place).toEqual({ edge: "bottom", fractionAlongEdge: 0.5 });
    expect(cornerOf(place, BAR, ROOM).left + BAR.length / 2).toBe(425);
    expect(at(60, 690).fractionAlongEdge).toBe(0);
    expect(at(890, 690).fractionAlongEdge).toBe(1);
  });
});

it("goes to the middle of an edge that the menu names, and home to its first place", () => {
  expect(placeOn("left")).toEqual({ edge: "left", fractionAlongEdge: 0.5 });
  expect(placeOn("bottom")).toBe(FIRST_PLACE);
});
