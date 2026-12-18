import { expect, it } from "vitest";

import type { Cost } from "./__fixtures__/cost-search.ts";
import {
  COST_SHAPES,
  prepareCost,
  confirmCost,
  sampleCost,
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

const clock = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) * 1000;
};

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 === 0
    ? (values[middle - 1]! + values[middle]!) / 2
    : values[middle]!;
}

function relativeLimits(rows: readonly Cost[]) {
  // Replacement alone supplies 42 rows and would set its own limit in a pooled median.
  const members = Map.groupBy(rows, (row) => row.member);
  const typical = median(
    [...members.values()].map((series) =>
      median(series.map((row) => row.rate)),
    ),
  );
  // With 3 ms batches, unloaded peaks reached 4.73× on Linux and 4.71× on macOS.
  return { peak: 5 * typical, increase: typical / 2 };
}

it("bounds the cost of growing templates, captures and requested words", () => {
  const samples = COST_SHAPES.filter(
    ({ name }) =>
      name.endsWith(" | text | a") ||
      name.startsWith("template ") ||
      name.startsWith("name end"),
  ).map((shape) =>
    sampleCost(shape, { quick: true, batchNs: 3_000_000 }, clock),
  );
  const limits = relativeLimits(samples.flatMap(({ screen }) => screen));
  const rows = samples.flatMap((sample) => confirmCost(sample, limits));
  expect(violations(rows, limits), `Peak limit ${limits.peak} ns/unit`).toEqual(
    [],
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

it("flags the same outlier when all operations slow down", () => {
  for (const scale of [1, 10]) {
    const rows = [
      { ...sample(scale, 1), member: "a", name: "a" },
      { ...sample(2 * scale, 1), member: "b", name: "b" },
      ...[1, 2, 4].map((size) => sample(12 * scale, size)),
    ];
    const limits = relativeLimits(rows);
    expect(violations(rows, limits).map(({ member }) => member)).toEqual([
      "test",
    ]);
  }
});

it("confirms a spike twice and keeps the faster result at each size", () => {
  const measured: number[] = [];
  const rates = [4, 5, 52, 52, 4, 6];
  const rows = confirmCost({
    screen: [sample(4, 1), sample(52, 4)],
    confirm(size) {
      measured.push(size);
      return sample(rates.shift()!, size);
    },
  });
  expect(measured).toEqual([1, 2, 4, 1, 2, 4]);
  expect(rows).toEqual([sample(4, 1), sample(4, 2), sample(6, 4)]);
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
