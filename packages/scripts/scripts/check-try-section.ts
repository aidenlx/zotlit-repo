#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { checkTrySection } from "#try-section";

const argv = await yargs(hideBin(process.argv))
  .usage(
    "$0 --files <list>\n\nFail when a pull request changes interface files and its description, in the PR_BODY environment variable, has no filled 试用 section.",
  )
  .option("files", {
    describe: "file with the changed paths of the pull request, one per line",
    type: "string",
    demandOption: true,
  })
  .strict()
  .version(false)
  .parse();

const paths = (await readFile(argv.files, "utf8"))
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean);
const verdict = checkTrySection(process.env.PR_BODY ?? "", paths);
console.log(verdict.reason);
if (!verdict.ok) process.exitCode = 1;
