#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { $ } from "zx";

import {
  SITE_REPOSITORY,
  SOURCE_REPOSITORY,
} from "@zotlit/config/repositories";

import { getWorkspaceRoot } from "#package-roots";
import {
  forwardPortCheck,
  forwardPortReport,
  PROMOTES_NEXT,
  versionGaps,
} from "#release/forward-port";
import { PUBLISHED_PLUGINS } from "#shell/plugins";
import { SITE_HEADING } from "#site-check";
import { siteCheckout } from "#site-checkout";

const argv = await yargs(hideBin(process.argv))
  .scriptName("promote")
  .usage(
    "$0 [--dry-run] [--since <commit>] [--remote origin] [--repo owner/name] [--cwd <path>] [--site-repo owner/name] [--site-cwd <path>]",
  )
  .option("dry-run", {
    type: "boolean",
    default: false,
    describe: "build and check the promotion commit, and push nothing",
  })
  .option("remote", { type: "string", default: "origin" })
  .option("repo", {
    type: "string",
    default: SOURCE_REPOSITORY,
    describe: "the GitHub repository of the product pull request",
  })
  .option("site-repo", {
    type: "string",
    default: SITE_REPOSITORY,
    describe: "the GitHub repository of the site pull request",
  })
  .option("cwd", {
    type: "string",
    describe: "the Git checkout of the product (default: this workspace)",
  })
  .option("site-cwd", {
    type: "string",
    describe:
      "the Git checkout of the site (default: ZOTLIT_SITE_DIR, else zotlit-site beside the product checkout)",
  })
  .option("since", {
    type: "string",
    describe:
      "check only the commits of the product's stable after this commit, for a stable that has no promotion yet",
  })
  .option("site-since", {
    type: "string",
    describe:
      "check only the commits of the site's stable after this commit, for a stable that has no promotion yet",
  })
  .option("next", { type: "string", default: "next" })
  .option("stable", { type: "string", default: "stable" })
  .epilogue(
    `Opens a promotion pull request from next to stable in zotlit-repo and in zotlit-site (ZotLit Home ADR 0011). It checks both repositories before it pushes to either. Each promotion commit has the tree of next and two parents, next and stable, and the trailer ${PROMOTES_NEXT}: <sha of next>. Merge it with "Create a merge commit": after the merge, the merge base of next and stable is that commit of next. When zotlit-site has no promotion, or its promotion changes no file in content/, the description of the zotlit-repo promotion gets a section "## ${SITE_HEADING}" that tells why the site needs no change, so that the site check of the promotion passes.

Before it builds the commit, it checks that each commit on stable since the last promotion is on next: named by a Forward-ported-from: <sha> or (cherry picked from commit <sha>) line on next, picked from next (its own such line names a commit of next), with the same patch on next, or with a change that next already holds. A commit that changes only version numbers is skipped: the version field of apps/*/package.json, and the version and minAppVersion of the generated manifest.json. An entry of a versions.json file is a change like any other. A released version entry of a versions.json file that only stable has, or whose value differs from next, also stops it: bring it to next in a pull request, or, when next removed or changed it on purpose, make stable match in a pull request to stable. A missing commit stops the promotion: forward-port it first, or start the check after it with --since (--site-since for zotlit-site) when next replaces it on purpose.`,
  )
  .strict()
  .wrap(null)
  .parse();

const STAT_LIMIT = 200;
const { remote } = argv;
const productCwd = argv.cwd ?? (await getWorkspaceRoot(import.meta.dirname));
const nextRef = `refs/remotes/${remote}/${argv.next}`;
const stableRef = `refs/remotes/${remote}/${argv.stable}`;

interface Target {
  readonly cwd: string;
  readonly repo: string;
  readonly since?: string;
  readonly sinceFlag: "--since" | "--site-since";
}

interface Promotion {
  readonly target: Target;
  readonly stable: string;
  readonly commit: string;
  readonly short: string;
  readonly title: string;
  readonly branch: string;
  readonly body: string;
}

async function prepare(
  target: Target,
): Promise<Promotion | "blocked" | "promoted"> {
  const { cwd, repo } = target;
  const git = $({ cwd, quiet: true });
  await git`git fetch -q ${remote} ${`+refs/heads/${argv.next}:${nextRef}`} ${`+refs/heads/${argv.stable}:${stableRef}`}`;
  const next = (await git`git rev-parse ${nextRef}`).stdout.trim();
  const stable = (await git`git rev-parse ${stableRef}`).stdout.trim();

  const commits = await forwardPortCheck({
    cwd,
    next,
    stable,
    ...(target.since ? { since: target.since } : {}),
  });
  if (commits.length > 0) {
    console.log(
      `${repo}: commits on ${argv.stable} since the last promotion:\n${forwardPortReport(commits)}`,
    );
  }
  const missing = commits.filter(({ status }) => status === "missing");
  const versionFiles = [
    ...new Set(
      Object.values(PUBLISHED_PLUGINS).map(({ versions }) => versions),
    ),
  ];
  const gaps: string[] = [];
  for (const path of versionFiles) {
    const show = async (rev: string) =>
      (await git({ nothrow: true })`git show ${`${rev}:${path}`}`).stdout;
    const onStable = await show(stable);
    if (onStable === "") continue;
    for (const entry of versionGaps((await show(next)) || "{}\n", onStable))
      gaps.push(`${path}: ${entry}`);
  }
  if (missing.length > 0)
    console.error(
      `\npromote: ${missing.length} commit(s) on ${argv.stable} of ${repo} are not found on ${argv.next}. For each one, either forward-port it to ${argv.next} (a pull request whose commit carries Forward-ported-from: <the full 40-character sha>), or, when ${argv.next} replaces it on purpose, start the check after it with ${target.sinceFlag} <commit>.`,
    );
  if (gaps.length > 0)
    console.error(
      `\npromote: ${gaps.length} released version entr${gaps.length === 1 ? "y" : "ies"} of ${argv.stable} ${gaps.length === 1 ? "differs" : "differ"} from ${argv.next}:\n${gaps.map((gap) => `  ${gap}`).join("\n")}\nThe promotion takes the versions files of ${argv.next}. For each entry, bring it to ${argv.next} in a pull request (the forward port of the release commit brings it). When ${argv.next} removed or changed the entry on purpose, keep that: change the entry on ${argv.stable} to match in a pull request to ${argv.stable}.`,
    );
  if (missing.length > 0 || gaps.length > 0) return "blocked";

  if (
    (
      await git({
        nothrow: true,
      })`git merge-base --is-ancestor ${next} ${stable}`
    ).exitCode === 0
  ) {
    console.log(
      `\n${repo}: ${argv.stable} already holds ${argv.next} at ${next.slice(0, 12)}; there is nothing to promote.`,
    );
    return "promoted";
  }

  const short = next.slice(0, 12);
  const title = `chore: promote next@${short} to stable`;
  const commit = (
    await git`git commit-tree ${`${next}^{tree}`} -p ${next} -p ${stable} -m ${title} -m ${`${PROMOTES_NEXT}: ${next}`}`
  ).stdout.trim();
  const treeOf = async (rev: string) =>
    (await git`git rev-parse ${`${rev}^{tree}`}`).stdout.trim();
  if ((await treeOf(commit)) !== (await treeOf(next)))
    throw new Error(
      `promote: the promotion commit of ${repo} does not have the tree of next.`,
    );
  const statLines = (await git`git diff --stat=120 ${stable} ${commit}`).stdout
    .trimEnd()
    .split("\n");
  const stat =
    statLines.length > STAT_LIMIT
      ? [...statLines.slice(0, STAT_LIMIT - 1), " …", statLines.at(-1)].join(
          "\n",
        )
      : statLines.join("\n");
  const body = [
    `Promotes \`${argv.next}\` at ${next} to \`${argv.stable}\`. The tree of this pull request is the tree of that commit.`,
    "",
    "Merge it with **Create a merge commit**, not squash: then the merge base of next and stable is the promoted commit, and the next promotion compares from it.",
    "",
    "Commits on stable since the last promotion:",
    "",
    "```",
    commits.length === 0 ? "none" : forwardPortReport(commits),
    "```",
    "",
    "<details><summary>Changes against stable</summary>",
    "",
    "```",
    stat,
    "```",
    "",
    "</details>",
    "",
  ].join("\n");
  console.log(
    `\nPromotion commit ${commit} of ${repo}: tree of ${argv.next} ${short}, parents ${short} and ${stable.slice(0, 12)}.`,
  );
  return {
    target,
    stable,
    commit,
    short,
    title,
    branch: `promote/${short}`,
    body,
  };
}

// The files that contentDigest of zotlit-site src/lib/site-manifest.ts hashes: each blob in content/, by its path and object id. The mode has no effect.
async function contentBlobs(cwd: string, rev: string): Promise<string> {
  const { stdout } = await $({
    cwd,
    quiet: true,
  })`git ls-tree -r -z ${rev} -- content`;
  return stdout
    .split("\0")
    .flatMap((entry) => {
      const [meta = "", path = ""] = entry.split("\t");
      const [, type, oid] = meta.split(" ");
      return type === "blob" ? [`${oid} ${path}`] : [];
    })
    .join("\n");
}

async function siteSection(
  site: Promotion | "promoted",
): Promise<string | undefined> {
  const section = (reason: string) =>
    [
      `## ${SITE_HEADING}`,
      "",
      `${reason} The site check of each pull request into \`${argv.next}\` compared its change with the site of \`${argv.next}\`, so this promotion needs no change of the site content.`,
      "",
    ].join("\n");
  if (site === "promoted")
    return section(
      `${argv.siteRepo} has no promotion: site \`${argv.stable}\` already holds site \`${argv.next}\`, so site \`${argv.next}\` has nothing that site \`${argv.stable}\` lacks.`,
    );
  const { cwd } = site.target;
  if (
    (await contentBlobs(cwd, site.stable)) !==
    (await contentBlobs(cwd, site.commit))
  )
    return undefined;
  return section(
    `The site promotion \`${site.branch}\` of ${site.target.repo} changes no file in \`content/\`: site \`${argv.next}\` at ${site.short} and site \`${argv.stable}\` at ${site.stable.slice(0, 12)} have the same content.`,
  );
}

async function open({
  target: { cwd, repo },
  commit,
  short,
  title,
  branch,
  body,
}: Promotion): Promise<string | undefined> {
  const git = $({ cwd, quiet: true });
  const opened = await git({
    nothrow: true,
  })`gh pr list --repo ${repo} --head ${branch} --base ${argv.stable} --state open --json url --jq .[].url`;
  if (opened.exitCode === 0 && opened.stdout.trim() !== "") {
    console.log(
      `A promotion pull request for ${argv.next}@${short} is already open in ${repo}: ${opened.stdout.trim()}. Merge it with "Create a merge commit", or close it and delete ${branch} to open a new one.`,
    );
    return opened.stdout.trim();
  }
  const others = await git({
    nothrow: true,
  })`gh pr list --repo ${repo} --base ${argv.stable} --state open --json url,headRefName --jq ${'.[] | select(.headRefName | startswith("promote/")) | .url'}`;
  if (others.exitCode === 0 && others.stdout.trim() !== "")
    console.log(
      `An earlier promotion pull request is still open in ${repo}: ${others.stdout.trim().split("\n").join(", ")}. This run opens a second one for ${argv.next}@${short}; close the earlier one, so that only one promotion merges.`,
    );
  const firstError = (stderr: string) =>
    stderr
      .split("\n")
      .find((line) => /rejected|error|fatal|failed/i.test(line))
      ?.trim() ?? stderr.trim().split("\n").at(-1);
  const pushed = await git({
    nothrow: true,
  })`git push -q ${remote} ${`${commit}:refs/heads/${branch}`}`;
  if (pushed.exitCode !== 0) {
    console.error(
      `promote: the push of ${branch} to ${remote} of ${repo} failed: ${firstError(pushed.stderr)}. When ${branch} is left from an earlier promotion of the same commit, delete it (git -C ${cwd} push ${remote} --delete ${branch}) and run again.`,
    );
    return undefined;
  }
  const created = await git({
    nothrow: true,
  })`gh pr create --repo ${repo} --base ${argv.stable} --head ${branch} --title ${title} --body ${body}`;
  if (created.exitCode !== 0) {
    const bodyFile = join(
      tmpdir(),
      `promote-${repo.replaceAll("/", "-")}-${short}.md`,
    );
    await writeFile(bodyFile, body);
    console.error(
      `promote: ${branch} is pushed to ${repo}, but gh pr create failed: ${firstError(created.stderr || created.stdout)}. Open the pull request with: gh pr create --repo ${repo} --base ${argv.stable} --head ${branch} --title '${title}' --body-file ${bodyFile}`,
    );
    return undefined;
  }
  const url = created.stdout.trim();
  console.log(`Opened ${url}. Merge it with "Create a merge commit".`);
  return url;
}

const targets: Target[] = [
  {
    cwd: productCwd,
    repo: argv.repo,
    ...(argv.since ? { since: argv.since } : {}),
    sinceFlag: "--since",
  },
  {
    cwd: argv.siteCwd ?? siteCheckout(productCwd, null),
    repo: argv.siteRepo,
    ...(argv.siteSince ? { since: argv.siteSince } : {}),
    sinceFlag: "--site-since",
  },
];
const prepared = [];
for (const target of targets) prepared.push(await prepare(target));
if (prepared.includes("blocked")) {
  console.error("Then promote again. Nothing was pushed.");
  process.exit(1);
}
const [product, site] = prepared;
const section =
  typeof product === "object" &&
  (site === "promoted" || typeof site === "object")
    ? await siteSection(site)
    : undefined;
const promotions = [
  typeof product === "object" && section !== undefined
    ? { ...product, body: `${product.body}\n${section}` }
    : product,
  site,
].filter((promotion): promotion is Promotion => typeof promotion === "object");
if (argv.dryRun) {
  for (const { target, branch, title, body } of promotions)
    console.log(
      `Dry run: nothing pushed. A real run pushes it to ${branch} and opens the pull request "${title}" to ${argv.stable} in ${target.repo}.\n\n${body}`,
    );
  process.exit(0);
}
const urls: string[] = [];
const failed: string[] = [];
for (const promotion of promotions) {
  const url = await open(promotion);
  if (url === undefined) failed.push(promotion.target.repo);
  else urls.push(url);
}
if (failed.length > 0) {
  console.error(
    `promote: the promotion of ${failed.join(" and ")} is not open. Open so far: ${urls.length === 0 ? "none" : urls.join(", ")}. Fix the step above, then open the rest; do not merge one promotion of a pair without the other.`,
  );
  process.exit(1);
}
