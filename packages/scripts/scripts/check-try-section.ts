#!/usr/bin/env node
import type { ChangedFile } from "#try-section";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { changedMessageKeys, checkTrySection } from "#try-section";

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

const readOrUndefined = (path: string) =>
  readFile(path, "utf8").catch(() => undefined);
const files: ChangedFile[] = [];
for (const filename of (await readFile(argv.files, "utf8"))
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean)) {
  files.push(
    filename.startsWith("messages/") && filename.endsWith(".json")
      ? {
          filename,
          messageKeys: changedMessageKeys(
            await readOrUndefined(join(argv["base-dir"], filename)),
            await readOrUndefined(filename),
          ),
        }
      : { filename },
  );
}
const verdict = checkTrySection(process.env.PR_BODY ?? "", files);
console.log(verdict.reason);
if (!verdict.ok) process.exitCode = 1;
