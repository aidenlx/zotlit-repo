#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { attributionLines } from "#ai-attribution";

async function checkMessage(file: string): Promise<string[]> {
  const lines = attributionLines(await readFile(file, "utf8"));
  return lines.length > 0
    ? ["Commit message credits an AI agent:", ...lines.map((l) => `  ${l}`)]
    : [];
}

const { file } = await yargs(hideBin(process.argv))
  .command(
    "$0 <mode> <file>",
    "Fail when a commit message credits an AI agent.",
  )
  .positional("mode", {
    choices: ["message"] as const,
    demandOption: true,
    describe: "what the file holds",
  })
  .positional("file", {
    type: "string",
    demandOption: true,
    describe: "the file of the commit message",
  })
  .strict()
  .version(false)
  .parse();
const problems = await checkMessage(file);

if (problems.length > 0) {
  console.error(`\n${problems.join("\n")}\n`);
  console.error("Remove the attribution lines and commit again.");
  process.exitCode = 1;
}
