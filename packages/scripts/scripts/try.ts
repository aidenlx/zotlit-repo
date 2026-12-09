#!/usr/bin/env node
import type { TryTarget, WorkflowRun } from "#try-build";
import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { $ } from "zx";

import { SOURCE_REPOSITORY } from "@zotlit/config/repositories";

import { getWorkspaceRoot } from "#package-roots";
import {
  parseTryTarget,
  pickNextBuild,
  pickPullRequestBuild,
  TRY_ARTIFACT,
  TRY_WORKFLOW,
  tryPaths,
} from "#try-build";

const argv = await yargs(hideBin(process.argv))
  .scriptName("mise run try")
  .usage(
    "$0 <pull-request | next>\n\nOpen the plugins that CI built for a pull request, or for the newest next, in a Fixture Vault of their own. Nothing is built on this computer.",
  )
  .demandCommand(1, 1)
  .strict()
  .version(false)
  .parse();

const started = performance.now();
const target = parseTryTarget(String(argv._[0]));
const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const paths = tryPaths(workspaceRoot, target);
const gh = $({ quiet: true, cwd: workspaceRoot });
const runFields = "databaseId,headSha,status,conclusion,url,createdAt";

async function findBuild(target: TryTarget) {
  if (target.kind === "next") {
    const runs = JSON.parse(
      (
        await gh`gh run list --repo ${SOURCE_REPOSITORY} --workflow ${TRY_WORKFLOW} --branch next --event push --limit 20 --json ${runFields}`
      ).stdout,
    ) as WorkflowRun[];
    return pickNextBuild(runs);
  }
  const { headRefOid, title } = JSON.parse(
    (
      await gh`gh pr view ${target.number} --repo ${SOURCE_REPOSITORY} --json headRefOid,title`
    ).stdout,
  ) as { headRefOid: string; title: string };
  console.error(`#${target.number} ${title}`);
  const runs = JSON.parse(
    (
      await gh`gh run list --repo ${SOURCE_REPOSITORY} --workflow ${TRY_WORKFLOW} --commit ${headRefOid} --limit 20 --json ${runFields}`
    ).stdout,
  ) as WorkflowRun[];
  return pickPullRequestBuild(runs, headRefOid);
}

const choice = await findBuild(target);
if ("reason" in choice) {
  console.error(`try: ${choice.reason}`);
  process.exit(1);
}
const { run } = choice;
if ("newer" in choice && choice.newer) {
  console.error(
    `A newer build of next is still running: ${choice.newer.url}. This opens the one before it.`,
  );
}

const have = await readFile(paths.commit, "utf8").catch(() => "");
if (have.trim() === run.headSha) {
  console.error(`The build of ${run.headSha.slice(0, 9)} is already here.`);
} else {
  console.error(
    `Downloading the build of ${run.headSha.slice(0, 9)}: ${run.url}`,
  );
  await rm(paths.download, { recursive: true, force: true });
  await mkdir(paths.download, { recursive: true });
  await gh`gh run download ${run.databaseId} --repo ${SOURCE_REPOSITORY} --name ${TRY_ARTIFACT} --dir ${paths.download}`;
  await writeFile(join(paths.download, "COMMIT"), `${run.headSha}\n`);
  await rm(paths.bundles, { recursive: true, force: true });
  await rename(paths.download, paths.bundles);
}

const exitCode = await new Promise<number | null>((resolve, reject) => {
  spawn(
    process.execPath,
    [
      join(workspaceRoot, "packages/scripts/scripts/obsidian-vault.ts"),
      "--fixture-root",
      paths.fixture,
      "open",
      paths.vault,
      "--bundles",
      paths.bundles,
    ],
    { cwd: workspaceRoot, stdio: "inherit" },
  )
    .on("error", reject)
    .on("close", resolve);
});
if (exitCode !== 0) process.exit(exitCode ?? 1);

const seconds = ((performance.now() - started) / 1000).toFixed(1);
console.error(`Ready in ${seconds} s: ${paths.vault}`);
