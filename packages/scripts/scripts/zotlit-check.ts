#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  ConfigError,
  formatResult,
  loadConfig,
  parseWorkers,
  runCheck,
} from "#zotlit-check";

async function options() {
  try {
    return await yargs(hideBin(process.argv))
      .scriptName("zotlit-check")
      .usage("$0 [--config <file>] [--root <folder>] [--workers <count>]")
      .option("config", {
        type: "string",
        default: "zotlit-check.config.ts",
        requiresArg: true,
        describe: "the config file",
      })
      .option("workers", {
        type: "string",
        requiresArg: true,
        describe:
          "the number of runtime check workers; wins over ZOTLIT_CHECK_WORKERS",
      })
      .option("root", {
        type: "string",
        requiresArg: true,
        describe: "the folder to check; defaults to the folder of the config",
      })
      .parserConfiguration({ "duplicate-arguments-array": false })
      .strict()
      .demandCommand(0, 0)
      .version(false)
      .fail(false)
      .parse();
  } catch (error) {
    throw new ConfigError(
      `zotlit-check: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

try {
  const values = await options();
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
