import { expect, it } from "vitest";

import type { DragSamples } from "./sheet-drag.ts";
import { dragOffset, releaseVelocity, settle } from "./sheet-drag.ts";

const heights = { half: 450, full: 800 };

it("settles a slow drag past the half point on the nearest detent", () => {
  expect(
    settle({
      detents: ["closed", "full"],
      heights,
      from: "full",
      dy: 420,
      velocity: 0.1,
    }),
  ).toBe("closed");
});

it("moves one detent on a flick that ends short of the half point", () => {
  expect(
    settle({
      detents: ["closed", "half", "full"],
      heights,
      from: "full",
      dy: 60,
      velocity: 0.8,
    }),
  ).toBe("half");
});

it("closes a full sheet that a flick leaves below the half point", () => {
  expect(
    settle({
      detents: ["closed", "half", "full"],
      heights,
      from: "full",
      dy: 700,
      velocity: 0.8,
    }),
  ).toBe("closed");
});

it("closes a sheet that starts at half when half is not a detent of it", () => {
  expect(
    settle({
      detents: ["closed", "full"],
      heights,
      from: "half",
      dy: 100,
      velocity: 0,
    }),
  ).toBe("closed");
});

it("reads no velocity from a finger that rests before it lifts", () => {
  const samples: DragSamples = [
    { atMs: 0, dy: 0 },
    { atMs: 50, dy: 100 },
    { atMs: 100, dy: 200 },
  ];
  expect(releaseVelocity(samples, { atMs: 120, dy: 200 })).toBeGreaterThan(1);
  expect(releaseVelocity(samples, { atMs: 400, dy: 200 })).toBe(0);
});

it("counts the travel of a flick whose samples have a gap where the window starts", () => {
  const samples: DragSamples = [
    { atMs: 0, dy: 0 },
    { atMs: 50, dy: 18 },
    { atMs: 162, dy: 149 },
    { atMs: 178, dy: 163 },
  ];
  expect(releaseVelocity(samples, { atMs: 193, dy: 162 })).toBeGreaterThan(1);
});

it("follows the finger down, and up only to the highest detent", () => {
  const detents = ["closed", "half", "full"] as const;
  const at = (dy: number) => dragOffset({ detents, heights, from: "half", dy });
  expect([at(120), at(-200), at(-500)]).toEqual([120, -200, -350]);
});
