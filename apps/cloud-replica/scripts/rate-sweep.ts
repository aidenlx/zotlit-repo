import { Miniflare } from "miniflare";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { SweepRow } from "@zotlit/item-query/rate-sweep";
import {
  committedRates,
  rowName,
  runSweep,
  slowRows,
  sweepClasses,
} from "@zotlit/item-query/rate-sweep";

import { bundleWorker, COMPATIBILITY } from "./bundle.ts";

/** The cases of one request, so that each answer comes within the time limit of a fetch. */
const CASES_PER_REQUEST = 20;

const { values } = parseArgs({
  options: { out: { type: "string" }, only: { type: "string" } },
});
if (values.out === undefined) throw new Error("Give --out <file>.");

const fromMiniflare = createRequire(
  createRequire(import.meta.url).resolve("miniflare"),
);
const { version } = fromMiniflare("workerd/package.json") as {
  version: string;
};

function cpuNs(): number {
  const used = process.threadCpuUsage();
  return (used.user + used.system) * 1000;
}

const classes = sweepClasses(cpuNs);
const { mainModule, modules } = await bundleWorker(
  join(import.meta.dirname, "rate-sweep-worker.ts"),
);
const miniflare = new Miniflare({
  workers: [
    {
      config: {
        name: "rate-sweep",
        manifest: { mainModule, modules },
        ...COMPATIBILITY,
      },
    },
  ],
});
await miniflare.ready;
try {
  const rows = await runSweep(
    classes,
    async (request) => {
      const answers: SweepRow[] = [];
      for (let at = 0; at < request.cases.length; at += CASES_PER_REQUEST) {
        const response = await miniflare.dispatchFetch("http://rate-sweep/", {
          method: "POST",
          body: JSON.stringify({
            ...request,
            cases: request.cases.slice(at, at + CASES_PER_REQUEST),
          }),
        });
        if (!response.ok) throw new Error(await response.text());
        answers.push(...((await response.json()) as SweepRow[]));
      }
      return answers;
    },
    { only: values.only, log: (line) => console.log(line) },
  );
  writeFileSync(
    values.out,
    JSON.stringify({ host: `workerd ${version}`, classes, rows }),
  );
  const slow = slowRows(rows, committedRates());
  console.log(
    JSON.stringify(
      {
        rows: rows.length,
        slow: slow
          .slice(0, 40)
          .map((row) => `${rowName(row)}: ${row.nsPerUnit.toFixed(1)} ns`),
      },
      null,
      1,
    ),
  );
} finally {
  await miniflare.dispose();
}
