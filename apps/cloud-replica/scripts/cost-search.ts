import { Miniflare } from "miniflare";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import type { Cost } from "@zotlit/item-query/cost-search";
import {
  COST_SHAPES,
  searchCost,
  violations,
} from "@zotlit/item-query/cost-search";

import { bundleWorker, COMPATIBILITY } from "./bundle.ts";

import { QUERY_WORK_LIMIT } from "#limits.ts";

const { host, out, only, quick } = await yargs(hideBin(process.argv))
  .usage(
    "$0 --host <node|workerd> --out <file> [--only <text>] [--quick]\n\nSearch the inputs that cost the most time for each charged unit.",
  )
  .option("quick", {
    type: "boolean",
    describe: "leave out the largest size of a text",
  })
  .option("host", {
    type: "string",
    requiresArg: true,
    describe: "the runtime of the search: node or workerd",
  })
  .option("out", {
    type: "string",
    requiresArg: true,
    describe: "the JSON file of the rows",
  })
  .option("only", {
    type: "string",
    requiresArg: true,
    describe: "search only the shapes whose name holds this text",
  })
  .parserConfiguration({ "duplicate-arguments-array": false })
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();
if ((host !== "node" && host !== "workerd") || !out)
  throw new Error("Give --host node|workerd --out <file>.");
async function worker() {
  const { mainModule, modules } = await bundleWorker(
    join(import.meta.dirname, "cost-search-worker.ts"),
  );
  return new Miniflare({
    workers: [
      {
        config: {
          name: "cost-search",
          manifest: { mainModule, modules },
          ...COMPATIBILITY,
        },
      },
    ],
  });
}
const clock = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) * 1000;
};
const mf = host === "workerd" ? await worker() : undefined;
const rows: Cost[] = [];
const overBudget: Cost[] = [];
try {
  for (const [index, shape] of COST_SHAPES.entries()) {
    if (only && !shape.name.includes(only)) continue;
    const options = {
      quick: quick ?? false,
      batchNs: host === "node" ? 2_000_000 : 8_000_000,
    };
    let series: Cost[];
    if (mf) {
      const response = await mf.dispatchFetch("http://cost-search/", {
        method: "POST",
        body: JSON.stringify({ index, options }),
      });
      if (!response.ok) throw new Error(await response.text());
      series = (await response.json()) as Cost[];
    } else series = searchCost(shape, options, clock);
    rows.push(...series);
    if (shape.kind === "literal")
      overBudget.push(...series.filter((row) => row.units > QUERY_WORK_LIMIT));
  }
} finally {
  await mf?.dispose();
}
if (rows.length === 0) throw new Error("No cost cases selected.");
const failures = violations(rows);
const worst = rows.toSorted((a, b) => b.rate - a.rate)[0];
writeFileSync(out, JSON.stringify({ host, rows, failures, overBudget }));
console.log(host, rows.length, "rows", failures.length, "failures", worst);
if (failures.length > 0 || overBudget.length > 0)
  throw new Error(`Check the cost failures in ${out}`);
