import { expect, it } from "vitest";

import {
  COST_SHAPES,
  prepareCost,
  RATE_LIMIT,
  violations,
} from "./__fixtures__/cost-search.ts";
import { observed } from "./__fixtures__/observed-work.ts";
import { SWEPT_MEMBERS } from "./__fixtures__/rate-sweep.ts";

it("generates a cost search for every registry member and operator", () => {
  expect(new Set(COST_SHAPES.map(({ member }) => member))).toEqual(
    new Set(SWEPT_MEMBERS.map(({ member }) => member)),
  );
});

it("bounds steps per charged unit for growing templates, captures and requested words", () => {
  for (const shape of COST_SHAPES) {
    if (
      !shape.name.startsWith("template ") &&
      !shape.name.startsWith("name end")
    )
      continue;
    const stepsAt = (size: number) => {
      const run = prepareCost(shape, size);
      observed.reset();
      const units = run();
      const steps = observed.total();
      expect(steps, shape.name).toBeGreaterThan(0);
      expect(steps, shape.name).toBeLessThanOrEqual(8 * units);
      return steps;
    };
    expect(stepsAt(131_072), shape.name).toBeLessThan(6 * stepsAt(32_768));
  }
});

it("flags sustained growth below the margin and a single peak above it", () => {
  const sample = (rate: number, size: number) => ({
    member: "test",
    name: "sample",
    units: size,
    ns: size * rate,
    rate,
    size,
  });
  expect(violations([1, 3, 8].map(sample))).toHaveLength(1);
  expect(violations([1, RATE_LIMIT + 0.1, 1].map(sample))).toHaveLength(1);
  expect(violations([1, 1, 1].map(sample))).toHaveLength(0);
});
