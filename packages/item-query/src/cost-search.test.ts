import { expect, it } from "vitest";

import {
  COST_SHAPES,
  confirmCost,
  RATE_LIMIT,
  violations,
} from "./__fixtures__/cost-search.ts";
import { SWEPT_MEMBERS } from "./__fixtures__/rate-sweep.ts";

it("generates a cost search for every registry member and operator", () => {
  expect(new Set(COST_SHAPES.map(({ member }) => member))).toEqual(
    new Set(SWEPT_MEMBERS.map(({ member }) => member)),
  );
});

const sample = (rate: number, size: number) => ({
  member: "test",
  name: "sample",
  units: size,
  ns: size * rate,
  rate,
  size,
});

it("flags sustained growth below the margin and a single peak above it", () => {
  expect(violations([1, 3, 8].map(sample))).toHaveLength(1);
  expect(violations([1, RATE_LIMIT + 0.1, 1].map(sample))).toHaveLength(1);
  expect(violations([1, 1, 1].map(sample))).toHaveLength(0);
});

it("uses the given peak for both confirmations and keeps the faster result at each size", () => {
  const measured: number[] = [];
  const rates = [4, 5, 8, 8, 4, 5];
  const rows = confirmCost(
    {
      screen: [sample(4, 1), sample(8, 4)],
      confirm(size) {
        measured.push(size);
        return sample(rates.shift()!, size);
      },
    },
    { peak: 7, increase: 0.7 },
  );
  expect(measured).toEqual([1, 2, 4, 1, 2, 4]);
  expect(rows).toEqual([sample(4, 1), sample(4, 2), sample(5, 4)]);
});

it("reports a sustained peak after two confirmations", () => {
  const measured: number[] = [];
  const rows = confirmCost({
    screen: [sample(4, 1), sample(52, 4)],
    confirm(size) {
      measured.push(size);
      return sample(size === 4 ? 52 : 4, size);
    },
  });
  expect(measured).toEqual([1, 2, 4, 1, 2, 4]);
  expect(violations(rows)).toHaveLength(1);
});
