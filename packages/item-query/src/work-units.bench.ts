import { readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { expect, it } from "vitest";

import type {
  HostTiming,
  RateTable,
  SweepRow,
  TextClass,
} from "./__fixtures__/rate-sweep.ts";
import {
  caseCounts,
  measureClass,
  RATE_TARGET,
  rowName,
  runSweep,
  slowRows,
  solveRates,
  SWEEP_SIZES,
  SWEPT_MEMBERS,
  sweepClasses,
} from "./__fixtures__/rate-sweep.ts";
import { TEST_NOW } from "./__fixtures__/test-helpers.ts";
import { WORK_CASES, workItem } from "./__fixtures__/work-cases.ts";
import { codeOfFault } from "./diagnose.ts";
import { evaluate } from "./filter-evaluate.ts";
import { planFilter } from "./filter-plan.ts";
import type { QueryClock } from "./query-clock.ts";
import { ITEMS } from "./query-items.ts";
import { roundDownToTwoDigits, WORK_UNIT_NS } from "./work-budget.ts";

const ONLY = process.env.ZOTLIT_BENCH_ONLY;
const OUT = process.env.ZOTLIT_BENCH_OUT;
const RUNS = Number(process.env.ZOTLIT_BENCH_RUNS ?? 3);
/** The file that the workerd sweep of `apps/cloud-replica/scripts/rate-sweep.ts` wrote, or `node` for a sweep in Node only. */
const SWEEP = process.env.ZOTLIT_RATE_SWEEP;
const WRITE = process.env.ZOTLIT_RATE_SWEEP_WRITE === "1";
const RATES = new URL("./text-rates.json", import.meta.url);

function cpuMs(run: () => void): number {
  const started = process.cpuUsage();
  run();
  const used = process.cpuUsage(started);
  return (used.user + used.system) / 1000;
}

/** The CPU time of this thread, without the threads of the garbage collector that run beside it. */
function cpuNs(): number {
  const used = process.threadCpuUsage();
  return (used.user + used.system) * 1000;
}

const NODE_TIMING: HostTiming = {
  coarse: { now: cpuNs, minNs: 500_000, runs: 2 },
  precise: { now: cpuNs, minNs: 4_000_000, runs: 3 },
};

interface HostSweep {
  readonly host: string;
  readonly classes: readonly TextClass[];
  readonly rows: readonly SweepRow[];
}

it("measures the CPU time of one work unit for each load of the language", () => {
  const rows = [];
  for (const load of WORK_CASES) {
    if (ONLY !== undefined && !`${load.member} ${load.variant}`.includes(ONLY))
      continue;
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
      variant: load.variant,
      units,
      cpuMs: +best.toFixed(1),
      nsPerUnit: +nsPerUnit.toFixed(2),
      overTarget: +(nsPerUnit / WORK_UNIT_NS).toFixed(2),
      floor: roundDownToTwoDigits((best * 1e6) / WORK_UNIT_NS),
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

it.runIf(SWEEP !== undefined)(
  "sweeps each member of the language over the classes of characters and holds each call to WORK_UNIT_NS",
  async () => {
    if (WRITE && (ONLY !== undefined || SWEEP === "node"))
      throw new Error("A sweep of some cases writes no rates.");
    const workerd =
      SWEEP === "node"
        ? undefined
        : (JSON.parse(readFileSync(SWEEP!, "utf8")) as HostSweep);
    const classes = workerd?.classes ?? sweepClasses(cpuNs);
    const node = await runSweep(
      classes,
      async (request) => measureClass(request, NODE_TIMING),
      { only: ONLY, log: (line) => console.log(line) },
    );
    const rows = [
      ...node.map((row) => ({ ...row, host: `node ${process.version}` })),
      ...(workerd?.rows ?? []).map((row) => ({ ...row, host: workerd!.host })),
    ];
    if (ONLY === undefined) {
      for (const hostRows of [node, ...(workerd ? [workerd.rows] : [])]) {
        const seen = new Set(hostRows.map(({ member }) => member));
        for (const { member } of SWEPT_MEMBERS)
          if (!seen.has(member))
            throw new Error(`Missing sweep row for ${member}`);
      }
    }
    let table = JSON.parse(readFileSync(RATES, "utf8")) as Pick<
      RateTable,
      "rates"
    >;
    if (WRITE) {
      const solved = solveRates(rows);
      table = { rates: solved.rates };
      writeFileSync(RATES, `${JSON.stringify(table, null, 2)}\n`);
      writeFileSync(
        new URL("./__fixtures__/text-measurements.json", import.meta.url),
        `${JSON.stringify(
          {
            workUnitNs: WORK_UNIT_NS,
            rateTarget: RATE_TARGET,
            sizes: SWEEP_SIZES,
            hosts: [...new Set(rows.map(({ host }) => host))],
            classes: classes.map(({ name }) => name),
            worst: solved.worst,
            counts: caseCounts(),
          },
          null,
          2,
        )}\n`,
      );
    }
    if (OUT !== undefined)
      writeFileSync(OUT, JSON.stringify({ load: loadavg(), rows }));
    const slow = slowRows(rows, table.rates);
    console.log(
      JSON.stringify(
        { load: loadavg(), rows: rows.length, slow: slow.slice(0, 40) },
        null,
        1,
      ),
    );
    expect(slow.map((row) => `${row.host} | ${rowName(row)}`)).toEqual([]);
  },
);
