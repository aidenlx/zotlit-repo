#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import type { RunTimings } from "./run-timings.ts";
import { TIMINGS_BASELINE } from "./timed-sequencer.ts";

const { sources } = await yargs(hideBin(process.argv))
  .scriptName("pnpm --filter @zotlit/e2e timings:baseline")
  .command(
    "$0 <sources..>",
    "Writes the file times of each End-to-end Run's timings.json into timings-baseline.json, which the shard plan reads.",
  )
  .positional("sources", {
    type: "string",
    array: true,
    demandOption: true,
    describe: "the timings.json of each run",
  })
  .fail((message, _error, parser) => {
    parser.showHelp();
    console.error(`\n${message}`);
    process.exit(2);
  })
  .strict()
  .version(false)
  .parse();
const baseline = JSON.parse(readFileSync(TIMINGS_BASELINE, "utf8")) as Record<
  string,
  number
>;
for (const source of sources) {
  const run = JSON.parse(readFileSync(source, "utf8")) as RunTimings;
  for (const module of run.modules) baseline[module.file] = module.ms;
}
const sorted = Object.fromEntries(
  Object.entries(baseline).sort(([a], [b]) => a.localeCompare(b)),
);
writeFileSync(TIMINGS_BASELINE, `${JSON.stringify(sorted, null, 2)}\n`);
console.log(`timings-baseline.json: ${Object.keys(sorted).length} files.`);
