import { Miniflare } from "miniflare";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import type { SweepRow } from "@zotlit/item-query/rate-sweep";
import {
  committedRates,
  rowName,
  runSweep,
  slowRows,
  sweepClasses,
} from "@zotlit/item-query/rate-sweep";

import { bundleWorker, COMPATIBILITY } from "./bundle.ts";

const CASES_PER_REQUEST = 20;

const { out, only } = await yargs(hideBin(process.argv))
  .usage("$0 --out <file> [--only <text>]\n\nRun the rate sweep in workerd.")
  .option("out", {
    type: "string",
    demandOption: true,
    requiresArg: true,
    describe: "the JSON file of the rows",
  })
  .option("only", {
    type: "string",
    requiresArg: true,
    describe: "sweep only the cases whose id holds this text",
  })
  .parserConfiguration({ "duplicate-arguments-array": false })
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();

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
    { only, log: (line) => console.log(line) },
  );
  writeFileSync(
    out,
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
