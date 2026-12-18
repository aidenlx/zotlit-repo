#!/usr/bin/env node
import type { ZotlitCheckConfig } from "#zotlit-check";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { formatResult, runCheck } from "#zotlit-check";

const { values } = parseArgs({
  options: { config: { type: "string", default: "zotlit-check.config.ts" } },
});
const configPath = resolve(values.config);
const { default: config } = (await import(pathToFileURL(configPath).href)) as {
  default: ZotlitCheckConfig;
};
const root = dirname(configPath);

const start = performance.now();
const result = runCheck(root, config);
const seconds = ((performance.now() - start) / 1000).toFixed(1);
const { errors, summary, ok } = formatResult(root, result, seconds);
for (const error of errors) console.error(error);
if (ok) console.log(summary);
else {
  console.error(summary);
  process.exitCode = 1;
}
