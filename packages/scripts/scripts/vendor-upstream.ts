#!/usr/bin/env node
import type { VendoredSource } from "#vendor-upstream";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { getWorkspaceRoot } from "#package-roots";
import {
  checkoutDir,
  checkoutVariable,
  checkVendoredDrift,
  checkVendoredTrees,
  DRIFT_GRACE_HOURS,
  extractCheckoutPaths,
  installVendoredTree,
  resolveCheckoutCommit,
  vendoredSourcePaths,
} from "#vendor-upstream";

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const { SOURCES } = (await import(
  pathToFileURL(join(workspaceRoot, "packages/scripts/vendor-sources.ts")).href
)) as { SOURCES: Readonly<Record<string, VendoredSource>> };

const COMMAND = "node packages/scripts/scripts/vendor-upstream.ts";
const USAGE = `Usage: ${COMMAND} <${Object.keys(SOURCES).join("|")}> [ref] [--checkout <path>]
       ${COMMAND} --check`;
const REFERENCE = `<source> [ref]  Copy the paths of <source> at ref (default HEAD) and write its provenance.json.
                A file in the renames of <source> goes to the path that renames gives for it.
                A source with a checkout is read from --checkout, else from the folder in its
                variable, else from ../<checkout>.<branch with / as ->, else from ../<checkout>.
                It refuses a commit of the checkout that is older than the copy.
--check         Fail when a copy differs from its provenance.json. For a copy from a checkout,
                also compare the source at the HEAD of that checkout. When they differ, the age
                is the time since the oldest commit on the first-parent history of HEAD that
                changed a copied file away from the recorded content. Up to the grace time of
                ${DRIFT_GRACE_HOURS} hours, print a notice and pass; past it, fail.
                With too little history for the age, print a notice and pass, but fail in CI
                (CI=true or WORKERS_CI=1). In CI, clone the source with the grace time and a
                day of history (--shallow-since=${DRIFT_GRACE_HOURS + 24}.hours.ago), then run git fetch --deepen=1
                in the clone: the step reads each file at the parent of the oldest commit that
                changed it. Clone with --depth 1 when git finds no commit in that time.
                With a checkout that is behind the copy, print a notice and pass. A clone in CI
                is new, so there a recorded commit that it does not hold comes from a squashed
                branch, and the step finds the age from the content.
                With no checkout, print a notice and pass, also in CI: the CI of a public
                repository has no token to clone a private source, so a local run beside a
                checkout of the source is the check there.
                With the variable set to a folder that does not exist, fail.
                A copy follows the next branch of its source. skipDrift on a source turns the
                drift step off: it prints the reason and passes, and the copy check still runs.
                A stable line sets it, because its copies come from a promotion of next. A
                source of lint and repository tooling sets it too, and has no grace time.
                A pull request that changes a copied file lands in its source alone. Each
                target repository then brings all the waiting changes in one refresh pull
                request, with the code fixes that a new rule needs.

Sources:
${Object.entries(SOURCES)
  .map(
    ([name, source]) =>
      `  ${name}: ${source.repository} into ${source.dest}${source.checkout === undefined ? "" : `, checkout ${source.checkout}, variable ${checkoutVariable(source.checkout)}`}${source.skipDrift === undefined ? "" : `, drift not checked (${source.skipDrift})`}`,
  )
  .join("\n")}`;

const {
  check,
  checkout: checkoutOption,
  source: name,
  ref,
} = await yargs(hideBin(process.argv))
  .command("$0 [source] [ref]", "copy a source, or check each copy")
  .usage(USAGE)
  .positional("source", {
    type: "string",
    describe: "the source to copy, from the list below",
  })
  .positional("ref", {
    type: "string",
    default: "HEAD",
    describe: "the commit, branch or tag of the source",
  })
  .option("check", {
    type: "boolean",
    describe: "check each copy, and copy nothing",
  })
  .option("checkout", {
    type: "string",
    requiresArg: true,
    describe: "the local checkout to read the source from",
  })
  .epilogue(REFERENCE)
  .wrap(null)
  .parserConfiguration({ "duplicate-arguments-array": false })
  .strict()
  .version(false)
  .parse();
if (check && name === undefined && checkoutOption === undefined) {
  try {
    await checkVendoredTrees(workspaceRoot, SOURCES);
    for (const notice of await checkVendoredDrift(workspaceRoot, SOURCES, {
      env: process.env,
      nowMs: Temporal.Now.instant().epochMilliseconds,
      ci: process.env.CI === "true" || process.env.WORKERS_CI === "1",
    })) {
      console.log(notice);
    }
  } catch (error) {
    fail(error);
  }
  console.log("Each vendored copy agrees with its provenance.json.");
  process.exit(0);
}
const source = check || name === undefined ? undefined : SOURCES[name];
if (source === undefined) {
  console.error(USAGE);
  process.exit(2);
}

const dest = join(workspaceRoot, source.dest);
const sourcePaths = vendoredSourcePaths(source);
const checkout =
  source.checkout === undefined
    ? undefined
    : resolve(
        checkoutOption ?? (await checkoutDir(workspaceRoot, source.checkout)),
      );
if (checkout !== undefined && !existsSync(checkout)) {
  console.error(
    `${source.repository} is read from a local checkout, and ${checkout} does not exist. Pass --checkout <path>.`,
  );
  process.exit(2);
}
const commit =
  checkout === undefined
    ? await resolveCommit(source.repository, ref)
    : await resolveCheckoutCommit({
        checkout,
        ref,
        paths: sourcePaths,
        dest,
      }).catch(fail);
const work = await mkdtemp(join(tmpdir(), "zotlit-vendor-"));

try {
  const tree = join(work, "tree");
  await mkdir(tree);
  if (checkout === undefined) {
    const archive = join(work, "source.tar.gz");
    await download(
      `https://codeload.github.com/${source.repository}/tar.gz/${commit}`,
      archive,
    );
    execFileSync("tar", ["-xzf", archive, "-C", tree, "--strip-components=1"]);
  } else {
    await extractCheckoutPaths({ checkout, commit, paths: sourcePaths, tree });
  }

  await installVendoredTree({ source, tree, dest, commit });
} finally {
  await rm(work, { recursive: true, force: true });
}

console.log(`${source.dest}: ${source.repository} at ${commit}.`);
console.log(source.next);

function fail(error: unknown): never {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

async function resolveCommit(repository: string, ref: string): Promise<string> {
  const url = `https://api.github.com/repos/${repository}/commits/${encodeURIComponent(ref)}`;
  const response = await fetch(url, {
    headers: { Accept: "application/vnd.github.sha" },
  });
  if (!response.ok) {
    throw new Error(
      `Could not resolve ${ref} in ${repository}: ${response.status} ${response.statusText}`,
    );
  }
  return (await response.text()).trim();
}

async function download(url: string, file: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Download of ${url} failed: ${response.status} ${response.statusText}`,
    );
  }
  await writeFile(file, Buffer.from(await response.arrayBuffer()));
}
