#!/usr/bin/env node
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  checkSite,
  readJsonFile,
  readProductNames,
  sourceLines,
} from "#site-check";
import {
  BETA_MANIFEST_URL,
  LIVE_FETCH,
  PRODUCTION_MANIFEST_URL,
  chooseManifestSource,
  fetchManifest,
} from "#site-manifest";

const PLUGIN_PACKAGE = "apps/obsidian/package.json";

const argv = await yargs(hideBin(process.argv))
  .usage(
    `$0 --base-dir <dir> --branch <name> --base <line> [--fork]\n\nFail when a pull request breaks the site: the site manifest lists a name that the base provides and the merge result does not, the pair reads a new name that the merge result does not provide, or the pull request raises the version of the Obsidian plugin and the site has no changelog page for it.`,
  )
  .option("base-dir", {
    describe: "root of a checkout of the base",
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
    `Run it from the root of the merge result of the pull request: the check reads the names that the merge result provides from there. A name that the base already lacks gives a note when the manifest of the line reads it. It tries each manifest ${LIVE_FETCH.attempts} times; a manifest that does not answer fails the check, and a 404 of a Preview means that the pull request has no pair.`,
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
  const product = async (dir: string, missing: string) => {
    const { version } = await readJsonFile<{ version: string }>(
      join(dir, PLUGIN_PACKAGE),
      missing,
    );
    return { names: await readProductNames(dir, missing), version };
  };
  const base = await product(
    argv["base-dir"],
    "The site check reads it from the checkout of the base. Give the root of that checkout as --base-dir and run the check again.",
  );
  const head = await product(
    ".",
    "The site check reads it from the merge result of the pull request. Merge the base branch into the pull request branch and run the check again from its root.",
  );
  const { failures, notes } = checkSite({
    pairBranch: choice.pairBranch,
    source: choice.source,
    base: base.names,
    head: head.names,
    pluginVersion: { base: base.version, head: head.version },
  });
  for (const note of notes) console.log(`NOTE ${note}`);
  for (const failure of failures) console.log(`FAIL ${failure}`);
  return failures.length === 0;
}

const passed = await run().catch((error: unknown) => {
  console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
  return false;
});
console.log(passed ? "The site check passed." : "The site check failed.");
if (!passed) process.exitCode = 1;
