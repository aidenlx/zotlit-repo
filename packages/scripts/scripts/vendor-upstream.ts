#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { getWorkspaceRoot } from "#package-roots";
import { SOURCES } from "#vendor-sources";
import {
  checkoutDir,
  checkoutVariable,
  checkVendoredDrift,
  checkVendoredTrees,
  extractCheckoutPaths,
  installVendoredTree,
  resolveCheckoutCommit,
} from "#vendor-upstream";

const COMMAND = "node packages/scripts/scripts/vendor-upstream.ts";
const USAGE = `Usage: ${COMMAND} <${Object.keys(SOURCES).join("|")}> [ref] [--checkout <path>]
       ${COMMAND} --check`;
const REFERENCE = `<source> [ref]  Copy the paths of <source> at ref (default HEAD) and write its provenance.json.
                A source with a checkout is read from --checkout, else from the folder in its
                variable, else from ../<checkout>.<branch with / as ->, else from ../<checkout>.
                It refuses a commit of the checkout that is older than the copy.
--check         Fail when a copy differs from its provenance.json, or when the source of a copy
                from a checkout differs from it at the HEAD of that checkout. With no checkout,
                or a checkout that is behind the copy, print a notice and pass. With the
                variable set to a folder that does not exist, fail.
                A copy follows the next branch of its source. A stable line sets skipDrift on
                the source, because its copies come from a promotion of next: the drift step
                then prints the reason and passes, and the copy check still runs.

Sources:
${Object.entries(SOURCES)
  .map(
    ([name, source]) =>
      `  ${name}: ${source.repository} into ${source.dest}${source.checkout === undefined ? "" : `, checkout ${source.checkout}, variable ${checkoutVariable(source.checkout)}`}${source.skipDrift === undefined ? "" : `, drift not checked (${source.skipDrift})`}`,
  )
  .join("\n")}`;

const {
  values: { check, checkout: checkoutOption, help },
  positionals: [name, ref = "HEAD"],
} = parseArgs({
  allowPositionals: true,
  options: {
    check: { type: "boolean" },
    checkout: { type: "string" },
    help: { type: "boolean" },
  },
});
if (help) {
  console.log(`${USAGE}\n\n${REFERENCE}`);
  process.exit(0);
}
const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
if (check && name === undefined && checkoutOption === undefined) {
  try {
    await checkVendoredTrees(workspaceRoot, SOURCES);
    for (const notice of await checkVendoredDrift(workspaceRoot, SOURCES)) {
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
const sourcePaths = [...source.paths, ...Object.keys(source.follows ?? {})];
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
