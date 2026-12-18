import { Miniflare } from "miniflare";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { Cost } from "@zotlit/item-query/cost-search";
import {
  COST_SHAPES,
  searchCost,
  violations,
} from "@zotlit/item-query/cost-search";

import { bundleWorker, COMPATIBILITY } from "./bundle.ts";

import { QUERY_WORK_LIMIT } from "#limits.ts";

const {
  values: { host, out, only, quick },
} = parseArgs({
  options: {
    quick: { type: "boolean" },
    host: { type: "string" },
    out: { type: "string" },
    only: { type: "string" },
  },
});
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
