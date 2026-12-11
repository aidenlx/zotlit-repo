#!/usr/bin/env node
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { checkTrySection, readChangedFiles } from "#try-section";

const argv = await yargs(hideBin(process.argv))
  .usage(
    "$0 --files <list> --base-dir <dir>\n\nFail when a pull request changes interface files and its description, in the PR_BODY environment variable, has no filled 试用 section.",
  )
  .option("files", {
    describe: "file with the changed paths of the pull request, one per line",
    type: "string",
    demandOption: true,
  })
  .option("base-dir", {
    describe:
      "folder with the Messages files of the merge base at their repository paths; a missing file counts as empty",
    type: "string",
    demandOption: true,
  })
  .strict()
  .version(false)
  .parse();

const verdict = checkTrySection(
  process.env.PR_BODY ?? "",
  await readChangedFiles(argv.files, argv["base-dir"]),
);
console.log(verdict.reason);
if (!verdict.ok) process.exitCode = 1;
