#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import { ConfigError, formatResult, loadConfig, runCheck } from "#zotlit-check";

const { values } = parseArgs({
  options: { config: { type: "string", default: "zotlit-check.config.ts" } },
});
const configPath = resolve(values.config);
const root = dirname(configPath);

try {
  const config = await loadConfig(configPath);
  const start = performance.now();
  const result = await runCheck(root, config);
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  const { errors, summary, ok } = formatResult(root, result, seconds);
  for (const error of errors) console.error(error);
  if (ok) console.log(summary);
  else {
    console.error(summary);
    process.exitCode = 1;
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exitCode = 2;
}
