#!/usr/bin/env node
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  SITE_HEADING,
  checkSite,
  readJsonFile,
  readProductNames,
  siteInterfaceFiles,
  sourceLines,
} from "#site-check";
import {
  BETA_MANIFEST_URL,
  LIVE_FETCH,
  PRODUCTION_MANIFEST_URL,
  chooseManifestSource,
  fetchManifest,
} from "#site-manifest";
import { readChangedFiles } from "#try-section";

const PLUGIN_PACKAGE = "apps/obsidian/package.json";

const argv = await yargs(hideBin(process.argv))
  .usage(
    `$0 --files <list> --base-dir <dir> --branch <name> --base <line> [--fork]\n\nFail when a pull request breaks the site: the site manifest lists a name that the merge result does not provide, the pull request changes interface files with no paired site change and no "## ${SITE_HEADING}" section in the description (the PR_BODY environment variable), or it raises the version of the Obsidian plugin and the site has no changelog page for it.`,
  )
  .option("files", {
    describe: "file with the changed paths of the pull request, one per line",
    type: "string",
    demandOption: true,
  })
  .option("base-dir", {
    describe: `folder with ${PLUGIN_PACKAGE} and the changed Messages files of the base, at their repository paths`,
    type: "string",
    demandOption: true,
  })
  .option("branch", {
    describe:
      "head branch of the pull request. With --base next, a zotlit-site branch with this name is its pair. With --base stable, the pull request has no pair, except a promote/ branch: its pair is the promotion of zotlit-site",
    type: "string",
    demandOption: true,
  })
  .option("base", {
    describe: `base branch of the pull request: next reads ${BETA_MANIFEST_URL} and the Preview of the pair, stable reads ${PRODUCTION_MANIFEST_URL} and, for a promote/ branch, ${BETA_MANIFEST_URL} as the pair`,
    choices: ["next", "stable"] as const,
    demandOption: true,
  })
  .option("fork", {
    describe: "the pull request comes from a fork, so it has no pair",
    type: "boolean",
    default: false,
  })
  .epilogue(
    `Run it from the root of the merge result of the pull request: the check reads the names that the merge result provides from there. It tries each manifest ${LIVE_FETCH.attempts} times; a manifest that does not answer fails the check, and a 404 of a Preview means that the pull request has no pair.`,
  )
  .strict()
  .version(false)
  .parse();

async function run(): Promise<boolean> {
  const choice = await chooseManifestSource(
    { base: argv.base, branch: argv.branch, fork: argv.fork },
    (url) => fetchManifest(url, LIVE_FETCH),
  );
  for (const note of choice.notes) console.log(note);
  for (const line of sourceLines(choice.source)) console.log(line);
  const version = async (dir: string, missing: string) =>
    (
      await readJsonFile<{ version: string }>(
        join(dir, PLUGIN_PACKAGE),
        missing,
      )
    ).version;
  const failures = checkSite({
    pairBranch: choice.pairBranch,
    source: choice.source,
    head: await readProductNames("."),
    interfaceFiles: siteInterfaceFiles(
      await readChangedFiles(argv.files, argv["base-dir"]),
    ),
    body: process.env.PR_BODY ?? "",
    pluginVersion: {
      base: await version(
        argv["base-dir"],
        "The step that writes the files of the base did not write it. Run the check again.",
      ),
      head: await version(
        ".",
        "Run the check from the root of the merge result.",
      ),
    },
  });
  for (const failure of failures) console.log(`FAIL ${failure}`);
  return failures.length === 0;
}

const passed = await run().catch((error: unknown) => {
  console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
  return false;
});
console.log(passed ? "The site check passed." : "The site check failed.");
if (!passed) process.exitCode = 1;
