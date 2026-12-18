import { cpus } from "node:os";
import { it } from "vitest";

import { RATE_LIMIT } from "./__fixtures__/cost-search.ts";
import type { Sample } from "./__fixtures__/rate-corpus.ts";
import { corpus, generated, now } from "./__fixtures__/rate-corpus.ts";
import { evaluate } from "./filter-evaluate.ts";
import { planFilter } from "./filter-plan.ts";

function cpuNs() {
  const { user, system } = process.threadCpuUsage();
  return (user + system) * 1000;
}

function measure({ filter, item, bypassFieldCache }: Sample) {
  const plan = planFilter(filter);
  if ("kind" in plan) throw new Error(`${filter} ${JSON.stringify(plan)}`);
  const { root } = plan;
  let units = 0;
  const clock = {
    now,
    timeZone: "UTC",
    work: {
      charge(value: number) {
        units += value;
      },
    },
  };
  evaluate(root, item, clock);

  function batch(target: number) {
    units = 0;
    let ns = 0;
    let count = 1;
    do {
      const uncachedItems = bypassFieldCache
        ? Array.from({ length: count }, () => ({ ...item }))
        : undefined;
      const start = cpuNs();
      for (let i = 0; i < count; i++)
        evaluate(root, uncachedItems?.[i] ?? item, clock);
      ns += cpuNs() - start;
      count *= 2;
    } while (ns < target);
    return ns / units;
  }
  const bestNsPerUnit = (targetNs: number) =>
    Math.min(batch(targetNs), batch(targetNs), batch(targetNs));
  const screeningRate = bestNsPerUnit(250_000);
  return screeningRate > RATE_LIMIT ? bestNsPerUnit(5_000_000) : screeningRate;
}

it("measures evaluator CPU time per charged unit", () => {
  const seed = Number(
    process.env.ZOTLIT_RATE_SEED ?? Math.floor(Math.random() * 2 ** 32),
  );
  const random = generated(seed).take(4096);
  let peak = 0;
  let worst = "";
  for (const samples of [corpus(), random])
    for (const test of samples) {
      const rate = measure(test);
      if (rate > peak) {
        peak = rate;
        worst = test.filter;
      }
    }
  console.log({ cpu: cpus()[0]?.model, seed, peak, worst });
});
