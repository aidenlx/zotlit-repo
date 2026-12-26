#!/usr/bin/env node
import type { Product } from "#release/lines";
import type { PublishRepoOptions } from "#release/publish-repo";
import type { PublishedPluginName } from "#shell/plugins";
import { Redacted } from "effect";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { $ } from "zx";

import { RELEASE_REPOSITORY, SOURCE_BRANCH } from "@zotlit/config/repositories";

import { getWorkspaceRoot } from "#package-roots";
import {
  githubTokenConfig,
  takeOidcRequestToken,
  takeReleaseRepoToken,
} from "#release/credentials";
import { ghReleaseHost, gitSourceTags } from "#release/github";
import { PRODUCTS, releaseLine, releaseTag } from "#release/lines";
import { startLocalStore } from "#release/local-store";
import { publishObsidian } from "#release/obsidian";
import { makeOutward } from "#release/outward";
import {
  bundleUrl,
  PACKAGE_STORE,
  packageStoreToken,
  storeBundle,
} from "#release/package-store";
import { RELEASE_BASES } from "#release/prepare";
import { releaseFileUrl, waitForFile } from "#release/public-release";
import {
  gitConfigEnv,
  pushShellCommit,
  releaseRefspecs,
} from "#release/publish-repo";
import { onBranchRelease } from "#release/source";
import { publishZotero } from "#release/zotero";
import { PUBLISHED_PLUGINS } from "#shell/plugins";

const token = takeReleaseRepoToken();
const oidcRequestToken = takeOidcRequestToken();
const root = await getWorkspaceRoot(import.meta.dirname);
const PRODUCT_NAMES = Object.keys(PRODUCTS).join(", ");
const publishUrl = (plugin: PublishedPluginName) =>
  `https://github.com/${PUBLISHED_PLUGINS[plugin].repository}.git`;
const standInOf = (plugin: PublishedPluginName) =>
  join(root, `.scratch/publish-remote/${plugin}.git`);

const epilogue = `Steps of obsidian, reader, resources, reader-pack and pandoc: build, check, pack, store, shell, check, commit, push, source tag. The push of a stable version sends the tag, waits for the public release, and then moves main, because Obsidian offers the version that main names. The first release into a publish repository whose main has no files sends the branches, and then the tag in a second push, because GitHub starts no run for a tag that arrives together with the first release workflow. Steps of zotero: build, release zt-<version>, update manifests, update channel, source tag. Each step skips what an earlier run finished, so a run that failed half way is run again as it is.

A real run publishes the version that apps/<app>/package.json names, from a clean checkout of a commit of origin/${SOURCE_BRANCH} or origin/stable: a beta or a stable version. A real run of obsidian, reader, resources, reader-pack or pandoc works in release.yml only, because the package store takes uploads from GitHub Actions alone. A stable hotfix is a pull request to stable: pnpm release --base stable, then release.yml.

Credentials:
  package store   the OIDC token of the job in GitHub Actions
  publish repos   RELEASE_REPO_TOKEN when set; elsewhere the Git and gh login
  source tags     the remote origin of this checkout

Publish repositories: obsidian ${PUBLISHED_PLUGINS.desktop.repository}, reader ${PUBLISHED_PLUGINS.reader.repository}, resources ${PUBLISHED_PLUGINS.resources.repository}, reader-pack ${PUBLISHED_PLUGINS["reader-pack"].repository}, pandoc ${PUBLISHED_PLUGINS.pandoc.repository}, zotero ${RELEASE_REPOSITORY}. Source tags: obsidian <version>, zotero zt-<version>, reader reader-<version>, resources resources-<version>, reader-pack reader-pack-<version>, pandoc pandoc-<version>.

resources is the Resource Pack, reader-pack the Reader Pack and pandoc the Pandoc Pack: the main.js of each holds the data files at byte offsets, so the build, the bundle package and the shell copy it byte for byte, and the check compares main.js alone. The Resource Pack has the version of ZotLit, and release.yml publishes it before ZotLit. The Reader Pack follows ZotLit Reader in the same way. The Pandoc Pack has a version line of its own, and pnpm release holds it to ZotLit's release line when one release carries both.

--dry-run publishes nothing: it reports the check of HEAD in place of refusing it, a local server takes the place of the package store, so the shell of the run names its address, a plugin's publish repository becomes the bare clone ${join(root, ".scratch/publish-remote/<plugin>.git")} (cloned and refreshed from the publish repository, read-only), and no tag is pushed. It prints each command a real run executes.`;

const argv = await yargs(hideBin(process.argv))
  .scriptName("release:publish")
  .version(false)
  .usage(
    "pnpm release:publish <obsidian|zotero|reader|resources|reader-pack|pandoc> [--dry-run [--version <v>]]",
  )
  .demandCommand(1, `Name the product: ${PRODUCT_NAMES}.`)
  .option("dry-run", {
    type: "boolean",
    default: false,
    describe: "replace every outward step with a local stand-in",
  })
  .option("version", {
    type: "string",
    describe:
      "with --dry-run: publish this version; package.json takes it for the run and gets its own back after",
  })
  .epilogue(epilogue)
  .strict()
  .wrap(null)
  .parse();

const product = String(argv._[0]) as Product;
if (!(product in PRODUCTS)) {
  console.error(
    `release:publish: the product is one of ${PRODUCT_NAMES}, not ${product}.`,
  );
  process.exit(2);
}
const dryRun = argv.dryRun;
if (argv.version && !dryRun) {
  console.error(
    "release:publish: --version takes --dry-run; a real run publishes the committed version.",
  );
  process.exit(2);
}
const say = (line: string) => console.log(line);
const git = $({ cwd: root, quiet: true });
const appPackage = join(root, PRODUCTS[product].app, "package.json");
const { name: appName, version: committed } = JSON.parse(
  await readFile(appPackage, "utf8"),
) as { name: string; version: string };
const version = argv.version ?? committed;
const line = releaseLine(version);
const sourceCommit = (await git`git rev-parse HEAD`).stdout.trim();
const outward = makeOutward({ dryRun, say });

if ((await git`git status --porcelain`).stdout.trim()) {
  if (!dryRun) {
    console.error(
      "release:publish: the checkout has changes that are not committed. A release builds a commit.",
    );
    process.exit(1);
  }
  say(
    "The checkout has changes that are not committed; the dry run builds them.",
  );
}
const source = await checkSource();
if (!source.ok) {
  if (!dryRun) {
    console.error(`release:publish: ${source.reason}`);
    process.exit(1);
  }
  say(`A real run refuses this HEAD: ${source.reason}`);
}
if (!dryRun && "plugin" in PRODUCTS[product] && !oidcRequestToken) {
  console.error(
    `release:publish: ${product} publishes in release.yml only, because the package store takes uploads from GitHub Actions alone. Use --dry-run on this machine.`,
  );
  process.exit(1);
}

say(
  `${dryRun ? "Dry run: " : ""}publish ${product} ${version} (${line} line) from ${sourceCommit.slice(0, 12)}.`,
);
say("release.yml runs the release gate (release-gate.yml) before this.");

try {
  await withVersion(appPackage, argv.version, async () => {
    const productInfo = PRODUCTS[product];
    if ("plugin" in productInfo) await obsidianPlugin(productInfo.plugin);
    else await zotero();
  });
} catch (error) {
  if (!dryRun) console.error(recovery());
  throw error;
}

say(
  `\nThe commands of the outward steps${dryRun ? " that a real run executes" : ""}:`,
);
for (const command of outward.commands) say(`  ${command}`);

function recovery(): string {
  return `\nThe publish of ${product} ${version} stopped at the last step above. Re-run the failed job${product === "zotero" ? ", or run pnpm release:publish zotero again on this commit" : ""}, because each step skips what an earlier run of the same commit finished.\n`;
}

async function checkSource(): Promise<
  { ok: true } | { ok: false; reason: string }
> {
  const shallow = await git`git rev-parse --is-shallow-repository`;
  if (shallow.stdout.trim() === "true") {
    return {
      ok: false,
      reason:
        "This clone has only a part of the Git history, so the release branch and the earlier tags cannot be checked. Run `git fetch --unshallow`, or check out with `fetch-depth: 0`.",
    };
  }
  for (const base of RELEASE_BASES) {
    const ref = `refs/remotes/origin/${base}`;
    await git`git fetch -q origin ${`+refs/heads/${base}:${ref}`}`;
    if (
      (await git({ nothrow: true })`git merge-base --is-ancestor HEAD ${ref}`)
        .exitCode === 0
    ) {
      await git`git fetch --tags origin`;
      const tags = (await git`git tag --merged HEAD`).stdout.split("\n");
      return onBranchRelease({ product, version, tags });
    }
  }
  return {
    ok: false,
    reason: `HEAD is not a commit of origin/${RELEASE_BASES.join(" or origin/")}. Merge it into one of them first.`,
  };
}

async function obsidianPlugin(plugin: PublishedPluginName) {
  const workDir = join(root, ".scratch/release-publish", product);
  const gitDir = join(workDir, "..", `${product}-publish-work.git`);
  const remoteUrl = publishUrl(plugin);
  const standIn = standInOf(plugin);
  const local = dryRun ? await startLocalStore() : undefined;
  const publishRepo: PublishRepoOptions = dryRun
    ? { gitDir, remote: await refreshStandIn(remoteUrl, standIn) }
    : {
        gitDir,
        remote: remoteUrl,
        ...(token ? { remoteConfig: githubTokenConfig(token) } : {}),
      };
  const urlIn = (store: string) =>
    bundleUrl(store, PUBLISHED_PLUGINS[plugin].bundlePackage, sourceCommit);
  const url = urlIn(local?.url ?? PACKAGE_STORE);
  try {
    const result = await publishObsidian({
      workspaceRoot: root,
      plugin,
      version,
      sourceCommit,
      sourceTag: releaseTag(product, version),
      workDir,
      build: async (env) => {
        await $({
          cwd: root,
          stdio: "inherit",
          env: { ...process.env, ...env },
        })`pnpm exec turbo run build --filter=${appName}`;
      },
      bundleUrl: url,
      storeBundle: (tarball) =>
        outward.run({
          command: ["PUT", tarball, urlIn(PACKAGE_STORE)],
          run: async () =>
            say(
              await storeBundle({
                url,
                tarball,
                token: await packageStoreToken(oidcRequestToken),
              }),
            ),
          standIn: async () =>
            say(
              await storeBundle({
                url,
                tarball,
                token: Redacted.make("dry-run"),
              }),
            ),
        }),
      publishRepo,
      pushShell: (shell, refs) =>
        outward.run({
          command: [
            "git",
            "push",
            "--atomic",
            remoteUrl,
            ...releaseRefspecs(shell, refs),
          ],
          ...(token ? { env: gitConfigEnv(githubTokenConfig(token)) } : {}),
          run: () => pushShellCommit(publishRepo, shell, refs),
          standIn: async () => {
            if (refs !== "tag")
              await pushShellCommit(publishRepo, shell, "branch");
          },
        }),
      waitForRelease: (tag) => {
        const { repository } = PUBLISHED_PLUGINS[plugin];
        const file = releaseFileUrl(repository, tag, "manifest.json");
        return outward.run({
          command: ["curl", "--fail", "--head", "--location", file],
          run: () =>
            waitForFile(file, {
              attempts: 120,
              everyMs: 10_000,
              stopped: `See the run "Plugin release" of ${tag} on https://github.com/${repository}/actions. When it is green, re-run this job, which then moves the branch.`,
            }),
        });
      },
      sourceTags: gitSourceTags({ cwd: root, outward }),
      say,
    });
    if (dryRun) {
      await reportDryRun(standIn, result.shell.branch, result.shell.commit);
    }
  } finally {
    await local?.close();
  }
}

async function zotero() {
  const obsidianVersion = (
    JSON.parse(
      await readFile(join(root, PRODUCTS.obsidian.app, "package.json"), "utf8"),
    ) as { version: string }
  ).version;
  await publishZotero({
    workspaceRoot: root,
    version,
    changelogVersion: obsidianVersion,
    sourceCommit,
    build: async () => {
      await $({
        cwd: root,
        stdio: "inherit",
      })`pnpm exec turbo run build --filter=@zotlit/zotero`;
    },
    buildUpdateManifests: async () => {
      await $({
        cwd: root,
        stdio: "inherit",
      })`node apps/zotero/scripts/build-update-json.ts`;
    },
    host: ghReleaseHost({
      repo: RELEASE_REPOSITORY,
      outward,
      ...(token ? { token } : {}),
    }),
    sourceTags: gitSourceTags({ cwd: root, outward }),
    say,
  });
}

async function refreshStandIn(
  remoteUrl: string,
  standIn: string,
): Promise<string> {
  const exists =
    (
      await git({
        nothrow: true,
      })`git --git-dir ${standIn} rev-parse --git-dir`
    ).exitCode === 0;
  if (!exists) {
    say(`Clone ${remoteUrl} into ${standIn} (read-only).`);
    await git`git clone -q --bare ${remoteUrl} ${standIn}`;
  }
  await git`git --git-dir ${standIn} fetch -q --prune --prune-tags ${remoteUrl} +refs/heads/*:refs/heads/* +refs/tags/*:refs/tags/*`;
  return standIn;
}

async function reportDryRun(standIn: string, branch: string, commit: string) {
  const inStandIn = (...args: string[]) =>
    git`git --git-dir ${standIn} ${args}`;
  say(`\n▸ The stand-in's ${branch} after the dry run`);
  say(
    (
      await inStandIn("log", "--graph", "--format=%h %s (%an)", "-4", branch)
    ).stdout.trimEnd(),
  );
  say(`\n▸ The tree of ${commit.slice(0, 12)}`);
  say(
    (
      await inStandIn(
        "ls-tree",
        "-r",
        "--format=%(objectmode) %(objectsize:padded) %(path)",
        commit,
      )
    ).stdout.trimEnd(),
  );
}

async function withVersion(
  path: string,
  override: string | undefined,
  run: () => Promise<void>,
) {
  if (!override || override === committed) return run();
  const original = await readFile(path, "utf8");
  const pkg = JSON.parse(original) as { version: string };
  const restore = () => writeFile(path, original);
  const onSignal = () => {
    void restore().then(() => process.exit(130));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  await writeFile(
    path,
    `${JSON.stringify({ ...pkg, version: override }, null, 2)}\n`,
  );
  say(`${path} names ${override} for this run.`);
  try {
    await run();
  } finally {
    await restore();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}
