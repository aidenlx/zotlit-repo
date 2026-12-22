#!/usr/bin/env node

import { hideBin } from "yargs/helpers";

import { runCli } from "./cli.ts";

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

runCli(hideBin(process.argv)).catch((error: unknown) => {
  process.stderr.write(`${toError(error).message}\n`);
  process.exitCode = 1;
});
