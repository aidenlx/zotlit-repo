import { describe, expect, it } from "vitest";

import { slideTo, toolWidth } from "#/core/shell/lane.ts";

describe("the width of one tool", () => {
  it("fills the room when all of them fit at 44 px", () => {
    expect(toolWidth(264, 6)).toBe(44);
    expect(toolWidth(330, 6)).toBe(55);
  });

  it("shows half a tool at the end when they do not fit", () => {
    for (const room of [100, 148, 200, 263]) {
      const shown = room / toolWidth(room, 6);
      expect(shown % 1, `${room} px`).toBeCloseTo(0.5);
      expect(toolWidth(room, 6)).toBeGreaterThanOrEqual(44);
    }
  });
});

describe("the slide to a tool", () => {
  const lane = { tool: 50, count: 7, room: 175, from: 0 };

  it("stays when the tool and half of each neighbor are in sight", () => {
    expect(slideTo(1, lane)).toBe(null);
    expect(slideTo(0, lane)).toBe(null);
  });

  it("shows the tool whole, with half of the next one", () => {
    expect(slideTo(3, lane)).toBe(50);
    expect(slideTo(3, { ...lane, from: 175 })).toBe(125);
  });

  it("ends at the last tool and at the first one", () => {
    expect(slideTo(6, lane)).toBe(175);
    expect(slideTo(0, { ...lane, from: 100 })).toBe(0);
  });

  it("does nothing when all tools fit", () => {
    expect(slideTo(6, { ...lane, room: 350 })).toBe(null);
  });
});
