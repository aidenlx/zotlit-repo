import type { NextVersion } from "#release/bump";
import type { Product, ReleaseLine } from "#release/lines";
import type {
  ChangelogEntry,
  Messages,
  PlannedBump,
  ProductCommits,
  ReleaseBase,
} from "#release/prepare";
import * as p from "@clack/prompts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { prerelease } from "semver";
import { hideBin } from "yargs/helpers";
import { $ } from "zx";

import { SOURCE_REPOSITORY } from "@zotlit/config/repositories";
import { sourceDigest } from "@zotlit/search-tokenizer/source-digest.ts";

import { parseManifest as parseObsidianManifest } from "#obsidian-manifest";
import { getWorkspaceRoot } from "#package-roots";
import { phonePass, repositoryInputs } from "#phone-pass";
import { releaseArgs } from "#release/args";
import {
  bumpOptions,
  lineConflict,
  nextVersion,
  preidOf,
  resolveVersionSpec,
} from "#release/bump";
import { PACKS, PRODUCTS, releaseLine, releaseTag } from "#release/lines";
import {
  changeSubjects,
  isReleaseBase,
  nightlyLine,
  packBump,
  recoverySteps,
  RELEASE_BASES,
  releasePrBody,
} from "#release/prepare";
import { siteChangelog } from "#release/site-changelog";
import { PUBLISHED_PLUGINS } from "#shell/plugins";
import { siteCheckout } from "#site-checkout";

const flags = await releaseArgs(hideBin(process.argv)).parse();

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);

interface AppMeta {
  name: Product;
  display: string;
  pkgPath: string;
}

const APPS: Record<Product, AppMeta> = {
  obsidian: {
    name: "obsidian",
    display: "@zotlit/obsidian",
    pkgPath: join(workspaceRoot, "apps/obsidian/package.json"),
  },
  zotero: {
    name: "zotero",
    display: "@zotlit/zotero",
    pkgPath: join(workspaceRoot, "apps/zotero/package.json"),
  },
  reader: {
    name: "reader",
    display: "@zotlit/reader",
    pkgPath: join(workspaceRoot, "apps/reader/package.json"),
  },
  resources: {
    name: "resources",
    display: "@zotlit/resources",
    pkgPath: join(workspaceRoot, "apps/resources/package.json"),
  },
  pandoc: {
    name: "pandoc",
    display: "@zotlit/pandoc-pack",
    pkgPath: join(workspaceRoot, "apps/pandoc-pack/package.json"),
  },
};

interface Bump {
  app: AppMeta;
  current: string;
  next: NextVersion;
  reason?: string;
}

const base = flags.base;
if (!isReleaseBase(base)) {
  console.error(
    `release: --base is one of ${RELEASE_BASES.join(", ")}, not ${base}.`,
  );
  process.exit(2);
}
const releaseBranch: ReleaseBase = base;
const dryRun = flags["dry-run"];

const requested = (Object.keys(PRODUCTS) as Product[]).filter(
  (name) => flags[name] !== undefined,
);
const interactive = requested.length === 0;
const git = $({ cwd: workspaceRoot, quiet: true });

p.intro(interactive ? "ZotLit release" : "ZotLit release (non-interactive)");

await assertCleanWorkingTree();
const branch = (await git`git branch --show-current`).stdout.trim();
if (branch !== releaseBranch) {
  fail(
    `A release to ${releaseBranch} starts on ${releaseBranch}, not ${branch || "a detached HEAD"}. Check out ${releaseBranch}, or name the base with --base.`,
  );
}
await assertInSyncWithOrigin(releaseBranch);
await git`git fetch --tags origin`;

const targets: AppMeta[] = interactive
  ? await pickApps()
  : requested.map((name) => APPS[name]);

const bumps: Bump[] = [];
for (const app of targets) {
  const current = (await readPackageJson(app.pkgPath)).version;
  const spec = flags[app.name];
  const zotlit = bumps.find((b) => b.app.name === "obsidian")?.next;
  const line =
    Object.hasOwn(PACKS, app.name) && zotlit !== undefined
      ? releaseLine(zotlit)
      : undefined;
  const next =
    spec === undefined
      ? await pickVersion(app, current, line)
      : resolveSpec(app, current, spec);
  if (next === null) cancel();
  bumps.push({ app, current, next });
}
await addPackForZotLit();
await addPackForTokenizer();
if (
  bumps.some((b) => b.app.name === "resources") &&
  !bumps.some((b) => b.app.name === "obsidian")
) {
  fail(
    "The Resource Pack holds the worker scripts of the ZotLit build at this commit, under the version of ZotLit. Without a ZotLit release they would not match the released ZotLit: release ZotLit with the pack.",
  );
}
const conflict = lineConflict({
  obsidian: bumps.find((b) => b.app.name === "obsidian")?.next,
  resources: bumps.find((b) => b.app.name === "resources")?.next,
  pandoc: bumps.find((b) => b.app.name === "pandoc")?.next,
});
if (conflict !== null) fail(conflict);
const changelog = await readChangelog();
const phoneEvidence = await phonePassEvidence();

await completeRelease();

async function completeRelease(): Promise<void> {
  const summary = bumps.map((b) => `${b.app.name}@${b.next}`).join(", ");
  if (
    !(await confirm(
      `Release ${summary}: commit the versions${dryRun ? "" : `, and open a pull request to ${releaseBranch}`}?`,
    ))
  )
    cancel();

  const releaseRef = `release/${bumps.map((b) => `${b.app.name}-${b.next}`).join("+")}`;
  const stagedPaths = new Set<string>();
  const s = p.spinner();
  const title = `chore: release ${summary}`;
  const bodyPath = join(workspaceRoot, ".scratch/release-pr.md");

  await git`git switch -q -c ${releaseRef}`;
  try {
    s.start("Bumping versions");
    for (const { app, next } of bumps) {
      await writePackageVersion(app.pkgPath, next);
      stagedPaths.add(app.pkgPath);
    }
    await syncObsidian(bumps, stagedPaths);
    await syncVersions("reader", bumps, stagedPaths);
    await syncVersions("resources", bumps, stagedPaths);
    await syncVersions("pandoc", bumps, stagedPaths);
    s.stop("Versions bumped");

    s.start("Refreshing lockfile");
    await $({ cwd: workspaceRoot, quiet: true })`pnpm install --lockfile-only`;
    stagedPaths.add(join(workspaceRoot, "pnpm-lock.yaml"));
    s.stop("Lockfile refreshed");

    await git`git add ${[...stagedPaths]}`;
    await $({
      cwd: workspaceRoot,
      stdio: "inherit",
    })`git commit -q -m ${title}`;
    await mkdir(dirname(bodyPath), { recursive: true });
    await writeFile(bodyPath, await releaseBody());
  } catch (error) {
    await abandon(releaseRef);
    throw error;
  }

  if (dryRun) {
    p.outro(
      `Dry run: the version commit is on the local branch ${releaseRef}, and the body of the pull request "${title}" is in ${bodyPath}. Nothing was pushed. Return with \`git switch ${releaseBranch} && git branch -D ${releaseRef}\`.`,
    );
    return;
  }

  const stopped = (step: string, stderr: string, pushed: boolean) =>
    fail(
      `${step} failed: ${stderr.trim()}\n\n${recoverySteps({
        base: releaseBranch,
        branch: releaseRef,
        createPullRequest: `gh pr create --repo ${SOURCE_REPOSITORY} --base ${releaseBranch} --head ${releaseRef} --title "${title}" --body-file ${bodyPath}`,
        pushed,
      })}`,
    );
  const push = await git({
    nothrow: true,
  })`git push -q -u origin ${releaseRef}`;
  if (push.exitCode !== 0) stopped("The push", push.stderr, false);
  const created = await git({
    nothrow: true,
  })`gh pr create --repo ${SOURCE_REPOSITORY} --base ${releaseBranch} --head ${releaseRef} --title ${title} --body-file ${bodyPath}`;
  if (created.exitCode !== 0) stopped("gh pr create", created.stderr, true);

  p.outro(
    `Opened ${created.stdout.trim()}. Its CI and the Release Check run the release gate. After it merges into ${releaseBranch} and the maintainer approves the run in the environment release, release.yml publishes ${summary}: each plugin's bundle in the package store, its shell and tag in its publish repository, and the release tags here. Approve or reject that run soon: later Release runs wait behind it.`,
  );
}

async function addPackForZotLit(): Promise<void> {
  const zotlit = bumps.find((b) => b.app.name === "obsidian")?.next;
  if (zotlit === undefined || bumps.some((b) => b.app.name === "resources"))
    return;
  const current = (await readPackageJson(APPS.resources.pkgPath)).version;
  const next = packBump(current, releaseLine(zotlit));
  p.log.info(
    `${APPS.resources.display}: ${current} → ${next}, because the Resource Pack holds the worker scripts of each ZotLit version.`,
  );
  bumps.push({
    app: APPS.resources,
    current,
    next,
    reason: "it holds the worker scripts of each ZotLit version",
  });
}

async function addPackForTokenizer(): Promise<void> {
  if (bumps.some((b) => b.app.name === "resources")) return;
  const current = (await readPackageJson(APPS.resources.pkgPath)).version;
  const tag = releaseTag("resources", current);
  if (!(await hasTag(tag))) return;
  if (sourceDigest(workspaceRoot, tag) === sourceDigest(workspaceRoot)) return;
  const zotlit = bumps.find((b) => b.app.name === "obsidian")?.next;
  const next = packBump(current, releaseLine(zotlit ?? current));
  p.log.info(
    `${APPS.resources.display}: ${current} → ${next}, because the Search Tokenizer changed since ${tag}.`,
  );
  bumps.push({
    app: APPS.resources,
    current,
    next,
    reason: `the Search Tokenizer changed since ${tag}`,
  });
}

async function hasTag(tag: string): Promise<boolean> {
  return (
    (
      await git({
        nothrow: true,
      })`git rev-parse --verify --quiet ${`refs/tags/${tag}^{commit}`}`
    ).exitCode === 0
  );
}

async function releaseBody(): Promise<string> {
  const planned: PlannedBump[] = bumps.map(
    ({ app, current, next, reason }) => ({
      product: app.name,
      display: app.display,
      current,
      next,
      ...(reason === undefined ? {} : { reason }),
    }),
  );
  const commits: ProductCommits[] = [];
  for (const { app, current } of bumps) {
    const since = releaseTag(app.name, current);
    commits.push({
      display: app.display,
      since: (await hasTag(since)) ? since : undefined,
      subjects: (await hasTag(since))
        ? changeSubjects(
            (
              await git`git log --no-merges --format=%s ${`${since}..${releaseBranch}`}`
            ).stdout,
          )
        : [],
    });
  }
  return releasePrBody({
    base: releaseBranch,
    bumps: planned,
    changelog,
    commits,
    evidence: [...phoneEvidence, ...(await nightlyEvidence())],
  });
}

async function phonePassEvidence(): Promise<readonly string[]> {
  const zotlit = bumps.find((b) => b.app.name === "obsidian");
  if (zotlit === undefined) return [];
  const tag = releaseTag("obsidian", zotlit.current);
  const verdict = await phonePass(
    await repositoryInputs(
      workspaceRoot,
      (await hasTag(tag)) ? tag : undefined,
    ),
  );
  if (verdict.reminder !== undefined) p.log.warn(verdict.reminder);
  return verdict.evidence;
}

async function readChangelog(): Promise<ChangelogEntry> {
  const zotlit = bumps.find((b) => b.app.name === "obsidian");
  if (zotlit === undefined) return { kind: "no-zotlit" };
  try {
    return await siteChangelog({
      siteDir: siteCheckout(workspaceRoot, releaseBranch),
      branch: releaseBranch,
      version: zotlit.next,
      productMessages: JSON.parse(
        await readFile(join(workspaceRoot, "messages/en.json"), "utf-8"),
      ) as Messages,
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

async function nightlyEvidence(): Promise<string[]> {
  if (releaseBranch === "stable")
    return [
      "- The nightly runs (End-to-end Run, Test Run) run on `next` only, so this release from `stable` has no nightly result. CI on the pull requests that brought this code to `stable` ran the lint and the tests of the changed packages and their dependents; no End-to-end Run ran on it.",
    ];
  const lines: string[] = [];
  for (const [name, workflow] of [
    ["Nightly End-to-end Run", "nightly-e2e.yml"],
    ["Nightly Test Run", "nightly-tests.yml"],
  ] as const) {
    const listed = await git({
      nothrow: true,
    })`gh run list --repo ${SOURCE_REPOSITORY} --workflow ${workflow} --branch ${releaseBranch} --limit 1 --json conclusion,url,headSha`;
    if (listed.exitCode !== 0) {
      lines.push(
        nightlyLine(name, releaseBranch, {
          kind: "error",
          detail:
            listed.stdout.trim().split("\n")[0] ?? `exit ${listed.exitCode}`,
        }),
      );
      continue;
    }
    const [run] = JSON.parse(listed.stdout) as {
      conclusion: string;
      url: string;
      headSha: string;
    }[];
    lines.push(
      nightlyLine(
        name,
        releaseBranch,
        run ? { kind: "run", ...run } : { kind: "none" },
      ),
    );
  }
  return lines;
}

async function abandon(releaseRef: string): Promise<void> {
  await git({ nothrow: true })`git reset -q --hard`;
  await git({ nothrow: true })`git switch -q ${releaseBranch}`;
  await git({ nothrow: true })`git branch -q -D ${releaseRef}`;
  p.log.error(
    `The release stopped before the push. The script deleted ${releaseRef} and returned to ${releaseBranch}. Fix the cause, then run pnpm release again.`,
  );
}

async function pickApps(): Promise<AppMeta[]> {
  const selection = await p.select({
    message: "Which app(s) to release?",
    options: [
      { value: "obsidian", label: "Obsidian (@zotlit/obsidian)" },
      { value: "zotero", label: "Zotero (@zotlit/zotero)" },
      { value: "both", label: "Obsidian and Zotero" },
      { value: "reader", label: "ZotLit Reader (@zotlit/reader)" },
      { value: "resources", label: "Resource Pack (@zotlit/resources)" },
      { value: "with-pack", label: "Obsidian and the Resource Pack" },
      { value: "pandoc", label: "Pandoc Pack (@zotlit/pandoc-pack)" },
      { value: "with-packs", label: "Obsidian and both packs" },
    ] as const,
  });
  if (p.isCancel(selection)) cancel();
  if (selection === "both") return [APPS.obsidian, APPS.zotero];
  if (selection === "with-pack") return [APPS.obsidian, APPS.resources];
  if (selection === "with-packs")
    return [APPS.obsidian, APPS.resources, APPS.pandoc];
  return [APPS[selection]];
}

async function pickVersion(
  app: AppMeta,
  current: string,
  line?: ReleaseLine,
): Promise<NextVersion | null> {
  const options: { value: NextVersion | "custom"; label: string }[] = [
    ...bumpOptions(current, line).map(({ kind, version }) => ({
      value: version,
      label: `${kind} (${version})`,
    })),
    { value: "custom", label: "custom…" },
  ];
  const picked = await p.select({
    message: `New version for ${app.display} (current ${current}, pre-release id ${preidOf(current)})`,
    options,
  });
  if (p.isCancel(picked)) return null;
  if (picked !== "custom") return picked;
  const custom = await p.text({
    message: "Enter custom version",
    validate: (val) =>
      nextVersion(current, val)
        ? undefined
        : `Enter a semver version greater than ${current}`,
  });
  if (p.isCancel(custom)) return null;
  return nextVersion(current, custom);
}

function resolveSpec(app: AppMeta, current: string, spec: string): NextVersion {
  const next = resolveVersionSpec(current, spec);
  if (next === null) {
    const kinds = bumpOptions(current).map(({ kind }) => kind);
    fail(
      `--${app.name} ${spec}: expected a semver version greater than the current version ${current}, or one of ${kinds.join(", ")}.`,
    );
  }
  p.log.info(`${app.display}: ${current} → ${next}`);
  return next;
}

async function confirm(message: string): Promise<boolean> {
  if (!interactive) {
    p.log.info(`${message} Yes (non-interactive).`);
    return true;
  }
  const answer = await p.confirm({ message });
  return !p.isCancel(answer) && answer;
}

async function syncObsidian(
  releases: Bump[],
  staged: Set<string>,
): Promise<void> {
  const obsidian = releases.find((b) => b.app.name === "obsidian");
  if (!obsidian || prerelease(obsidian.next) !== null) return;

  const pkg = await readPackageJson(APPS.obsidian.pkgPath);
  pkg.version = obsidian.next;

  const manifest = parseObsidianManifest(pkg);
  const manifestPath = join(workspaceRoot, "manifest.json");
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  staged.add(manifestPath);

  const versionsPath = join(workspaceRoot, "versions.json");
  const versions = JSON.parse(await readFile(versionsPath, "utf-8")) as Record<
    string,
    string
  >;
  versions[manifest.version] = manifest.minAppVersion;
  await writeFile(versionsPath, `${JSON.stringify(versions, null, 2)}\n`);
  staged.add(versionsPath);
}

async function syncVersions(
  name: "reader" | "resources" | "pandoc",
  releases: Bump[],
  staged: Set<string>,
): Promise<void> {
  const release = releases.find((b) => b.app.name === name);
  if (!release || prerelease(release.next) !== null) return;
  const pkg = await readPackageJson(APPS[name].pkgPath);
  pkg.version = release.next;
  const manifest = parseObsidianManifest(pkg);
  const versionsPath = join(workspaceRoot, PUBLISHED_PLUGINS[name].versions);
  const versions = JSON.parse(await readFile(versionsPath, "utf-8")) as Record<
    string,
    string
  >;
  versions[manifest.version] = manifest.minAppVersion;
  await writeFile(versionsPath, `${JSON.stringify(versions, null, 2)}\n`);
  staged.add(versionsPath);
}

function isPackageJson(
  value: unknown,
): value is Record<string, unknown> & { version: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    typeof value.version === "string"
  );
}

async function readPackageJson(
  path: string,
): Promise<Record<string, unknown> & { version: string }> {
  const pkg: unknown = JSON.parse(await readFile(path, "utf-8"));
  if (!isPackageJson(pkg)) throw new Error(`${path} has no version`);
  return pkg;
}

async function writePackageVersion(
  path: string,
  version: NextVersion,
): Promise<void> {
  const pkg = await readPackageJson(path);
  pkg.version = version;
  await writeFile(path, `${JSON.stringify(pkg, null, 2)}\n`);
}

async function assertCleanWorkingTree(): Promise<void> {
  const status = (await git`git status --porcelain`).stdout.trim();
  if (status.length === 0) return;
  fail(`Working tree is not clean. Commit or stash changes first:\n${status}`);
}

async function assertInSyncWithOrigin(branch: string): Promise<void> {
  await git`git fetch -q origin ${`+refs/heads/${branch}:refs/remotes/origin/${branch}`}`;
  const counts = (
    await git`git rev-list --left-right --count ${`origin/${branch}...HEAD`}`
  ).stdout.trim();
  const [behind, ahead] = counts.split(/\s+/).map(Number) as [number, number];
  if (behind > 0 && ahead > 0) {
    fail(
      `${branch} has diverged from origin/${branch} (${ahead} ahead, ${behind} behind). Reconcile before releasing.`,
    );
  }
  if (behind > 0) {
    fail(
      `${branch} is ${behind} commit(s) behind origin/${branch}. Pull before releasing.`,
    );
  }
  if (ahead > 0) {
    fail(
      `${branch} has ${ahead} commit(s) that origin/${branch} lacks. Merge them into origin/${branch} first: a release carries its version commit alone.`,
    );
  }
}

function fail(message: string, exitCode = 1): never {
  p.cancel(message);
  process.exit(exitCode);
}

function cancel(): never {
  p.cancel("Release cancelled.");
  process.exit(0);
}
