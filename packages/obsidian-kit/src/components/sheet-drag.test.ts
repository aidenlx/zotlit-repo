import { expect, it } from "vitest";

import { releaseVelocity, settle } from "./sheet-drag.ts";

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
  const samples = [
    { atMs: 0, dy: 0 },
    { atMs: 50, dy: 100 },
    { atMs: 100, dy: 200 },
  ];
  expect(releaseVelocity(samples, { atMs: 120, dy: 200 })).toBeGreaterThan(1);
  expect(releaseVelocity(samples, { atMs: 400, dy: 200 })).toBe(0);
});
