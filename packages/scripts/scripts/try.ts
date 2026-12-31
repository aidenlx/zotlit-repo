#!/usr/bin/env node
import type {
  BuildChoice,
  PullRequestState,
  TryTarget,
  WorkflowRun,
} from "#try-build";
import { spawn } from "node:child_process";
import {
  mkdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { $ } from "zx";

import { SOURCE_REPOSITORY } from "@zotlit/config/repositories";

import { refuseAgentOnHost } from "#host-obsidian";
import { getWorkspaceRoot } from "#package-roots";
import {
  parseTryTarget,
  pickNextBuild,
  pickPullRequestBuild,
  pullRequestNotice,
  TRY_ARTIFACT,
  TRY_WORKFLOW,
  tryPaths,
} from "#try-build";

const argv = await yargs(hideBin(process.argv))
  .scriptName("mise run try")
  .usage(
    "$0 <pull-request | next>\n\nOpen the plugins that CI built for a pull request, or for the newest next, in a Fixture Vault of their own. Nothing is built on this computer.",
  )
  .strictOptions()
  .version(false)
  .parse();

refuseAgentOnHost("mise run try");

class Stop extends Error {}

function stop(message: string): never {
  throw new Stop(message);
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

const started = performance.now();
const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const gh = $({ quiet: true, nothrow: true, cwd: workspaceRoot });
const runFields = "databaseId,headSha,status,conclusion,url,createdAt";

async function ask(
  command: Promise<{ exitCode: number | null; stdout: string; stderr: string }>,
): Promise<string> {
  const result = await command;
  if (result.exitCode !== 0) {
    stop(
      `GitHub did not answer: ${firstLine(result.stderr)}\nCheck the internet connection and that "gh auth status" shows you signed in, then run the command again.`,
    );
  }
  return result.stdout;
}

async function findBuild(
  target: TryTarget,
): Promise<{ choice: BuildChoice; notice?: string | undefined }> {
  if (target.kind === "next") {
    const runs = JSON.parse(
      await ask(
        gh`gh run list --repo ${SOURCE_REPOSITORY} --workflow ${TRY_WORKFLOW} --branch next --event push --limit 20 --json ${runFields}`,
      ),
    ) as WorkflowRun[];
    return { choice: pickNextBuild(runs) };
  }
  const view =
    await gh`gh pr view ${target.number} --repo ${SOURCE_REPOSITORY} --json headRefOid,title,state`;
  if (
    view.exitCode !== 0 &&
    /could not resolve to a pullrequest|no pull requests? found/i.test(
      view.stderr,
    )
  ) {
    stop(
      `There is no pull request #${target.number} in ${SOURCE_REPOSITORY}.\nCheck the number on GitHub, then run the command again.`,
    );
  }
  const { headRefOid, title, state } = JSON.parse(
    await ask(Promise.resolve(view)),
  ) as { headRefOid: string; title: string; state: PullRequestState };
  console.error(`#${target.number} ${title}`);
  const runs = JSON.parse(
    await ask(
      gh`gh run list --repo ${SOURCE_REPOSITORY} --workflow ${TRY_WORKFLOW} --commit ${headRefOid} --limit 20 --json ${runFields}`,
    ),
  ) as WorkflowRun[];
  return {
    choice: pickPullRequestBuild(runs, headRefOid, state),
    notice: pullRequestNotice(state),
  };
}

async function main(): Promise<number> {
  if (argv._.length !== 1) {
    stop(
      'Say what to open: "mise run try <number>" opens the build of the pull request with that number, and "mise run try next" opens the build of next.',
    );
  }
  let target: TryTarget;
  try {
    target = parseTryTarget(String(argv._[0]));
  } catch (error) {
    stop(error instanceof Error ? error.message : String(error));
  }
  const paths = tryPaths(workspaceRoot, target);
  const { choice, notice } = await findBuild(target);
  if ("reason" in choice) stop(choice.reason);
  if (notice) console.error(notice);
  const { run } = choice;
  if (choice.newer) {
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
    const download =
      await gh`gh run download ${run.databaseId} --repo ${SOURCE_REPOSITORY} --name ${TRY_ARTIFACT} --dir ${paths.download}`;
    if (download.exitCode !== 0) {
      await rm(paths.download, { recursive: true, force: true });
      await rmdir(paths.root).catch(() => undefined);
      stop(
        `The build could not be downloaded: ${firstLine(download.stderr)}\nRun the command again. GitHub keeps a build for 90 days and then deletes it; "mise run try next" opens the newest build of next.`,
      );
    }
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
  if (exitCode !== 0) return exitCode ?? 1;

  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.error(`Ready in ${seconds} s: ${paths.vault}`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  if (!(error instanceof Stop)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
