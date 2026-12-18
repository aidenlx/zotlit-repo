import { expect, it } from "vitest";

import {
  COST_SHAPES,
  searchCost,
  RATE_LIMIT,
  violations,
} from "./__fixtures__/cost-search.ts";
import { SWEPT_MEMBERS } from "./__fixtures__/rate-sweep.ts";

it("generates a cost search for every registry member and operator", () => {
  expect(new Set(COST_SHAPES.map(({ member }) => member))).toEqual(
    new Set(SWEPT_MEMBERS.map(({ member }) => member)),
  );
});

const clock = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) * 1000;
};

it("bounds the cost of growing templates, captures and requested words", () => {
  const rows = COST_SHAPES.filter(
    ({ name }) => name.startsWith("template ") || name.startsWith("name end"),
  ).flatMap((shape) =>
    searchCost(shape, { quick: true, batchNs: 1_000_000 }, clock),
  );
  expect(violations(rows)).toEqual([]);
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
