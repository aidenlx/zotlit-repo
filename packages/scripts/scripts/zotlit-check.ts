#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  ConfigError,
  formatResult,
  loadConfig,
  parseWorkers,
  runCheck,
} from "#zotlit-check";

function options() {
  try {
    return parseArgs({
      options: {
        config: { type: "string", default: "zotlit-check.config.ts" },
        workers: { type: "string" },
        root: { type: "string" },
      },
    }).values;
  } catch (error) {
    throw new ConfigError(
      `zotlit-check: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

try {
  const values = options();
  const configPath = resolve(values.config);
  const workers =
    parseWorkers(values.workers, "--workers") ??
    parseWorkers(
      process.env.ZOTLIT_CHECK_WORKERS || undefined,
      "ZOTLIT_CHECK_WORKERS",
    );
  const config = await loadConfig(configPath);
  const start = performance.now();
  const root = values.root ? resolve(values.root) : dirname(configPath);
  const result = await runCheck(root, config, {
    workers,
    configFile: configPath,
  });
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
