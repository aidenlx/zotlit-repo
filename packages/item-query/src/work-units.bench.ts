import { writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { it } from "vitest";

import { TEST_NOW } from "./__fixtures__/test-helpers.ts";
import { WORK_CASES, workItem } from "./__fixtures__/work-cases.ts";
import { codeOfFault } from "./diagnose.ts";
import { evaluate } from "./filter-evaluate.ts";
import { planFilter } from "./filter-plan.ts";
import type { QueryClock } from "./query-clock.ts";
import { ITEMS } from "./query-items.ts";
import { WORK_UNIT_NS } from "./work-budget.ts";

const ONLY = process.env.ZOTLIT_BENCH_ONLY;
const OUT = process.env.ZOTLIT_BENCH_OUT;
const RUNS = Number(process.env.ZOTLIT_BENCH_RUNS ?? 3);

function cpuMs(run: () => void): number {
  const started = process.cpuUsage();
  run();
  const used = process.cpuUsage(started);
  return (used.user + used.system) / 1000;
}

/** Rounded down to two digits. */
function floorOf(units: number): number {
  const step =
    10 ** Math.max(0, Math.floor(Math.log10(Math.max(units, 1))) - 1);
  return Math.floor(units / step) * step;
}

it("measures the CPU time of one work unit for each load of the language", () => {
  const rows = [];
  for (const load of WORK_CASES) {
    if (ONLY !== undefined && !load.member.includes(ONLY)) continue;
    const plan = planFilter(load.filter);
    if ("kind" in plan)
      throw new Error(`${load.filter}: ${codeOfFault(plan, ITEMS)}`);
    const item = workItem(load.item);
    let units = 0;
    const clock: QueryClock = {
      now: Temporal.Instant.from(TEST_NOW),
      timeZone: "Europe/Berlin",
      work: {
        charge: (charged) => {
          units += charged;
        },
      },
    };
    let best = Infinity;
    for (let run = 0; run < RUNS; run++) {
      units = 0;
      best = Math.min(
        best,
        cpuMs(() => evaluate(plan.root, item, clock)),
      );
    }
    const nsPerUnit = (best * 1e6) / units;
    const row = {
      member: load.member,
      input: load.input,
      units,
      cpuMs: +best.toFixed(1),
      nsPerUnit: +nsPerUnit.toFixed(2),
      overTarget: +(nsPerUnit / WORK_UNIT_NS).toFixed(2),
      floor: floorOf((best * 1e6) / WORK_UNIT_NS),
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  console.log(
    JSON.stringify(
      {
        load: loadavg(),
        worst: rows.toSorted((a, b) => b.nsPerUnit - a.nsPerUnit).slice(0, 15),
      },
      null,
      1,
    ),
  );
  if (OUT !== undefined)
    writeFileSync(OUT, JSON.stringify({ load: loadavg(), rows }, null, 1));
});
