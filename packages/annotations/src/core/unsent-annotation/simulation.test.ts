import type { Fault } from "#__fixtures__/unsent-annotation/simulation.ts";
import { expect, it } from "vitest";

import { simulate } from "#__fixtures__/unsent-annotation/simulation.ts";

function lossesOf(runs: number, options: { alone?: boolean; fault?: Fault }) {
  const losses = new Map<string, number>();
  for (let seed = 1; seed <= runs; seed += 1)
    for (const loss of simulate({ seed, steps: 60, ...options }))
      if (!losses.has(loss)) losses.set(loss, seed);
  return losses;
}

const RUNS = 2000;

it("loses nothing with no message while a computer edits the same library", () => {
  expect(lossesOf(RUNS, {})).toEqual(new Map());
});

it("loses nothing with no message on one device alone", () => {
  expect(lossesOf(RUNS, { alone: true })).toEqual(new Map());
});

it.each<Fault>(["forgets-sent", "removes-at-answer", "sync-proves-save"])(
  "sees the loss of a device that %s",
  (fault) => {
    expect(lossesOf(200, { alone: true, fault }).size).toBeGreaterThan(0);
  },
);
