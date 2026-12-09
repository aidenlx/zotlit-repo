#!/usr/bin/env node
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { $ } from "zx";

import { SOURCE_REPOSITORY } from "@zotlit/config/repositories";

import { getWorkspaceRoot } from "#package-roots";
import {
  carryReleaseVersions,
  forwardPortCheck,
  forwardPortReport,
  PROMOTES_NEXT,
} from "#release/forward-port";
import { PUBLISHED_PLUGINS } from "#shell/plugins";

const argv = await yargs(hideBin(process.argv))
  .scriptName("promote")
  .usage(
    "$0 [--dry-run] [--since <commit>] [--remote origin] [--repo owner/name] [--cwd <path>]",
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
    describe: "the GitHub repository of the pull request",
  })
  .option("cwd", {
    type: "string",
    describe: "the Git checkout to work in (default: this workspace)",
  })
  .option("since", {
    type: "string",
    describe:
      "check only the commits of stable after this commit, for a stable that has no promotion yet",
  })
  .option("next", { type: "string", default: "next" })
  .option("stable", { type: "string", default: "stable" })
  .epilogue(
    `Opens the promotion pull request from next to stable. The promotion commit has the tree of next and two parents, next and stable, and the trailer ${PROMOTES_NEXT}: <sha of next>. Only its versions.json files differ from next: they also keep each released version that only stable lists, so the shell of the next release still lists it. Merge it with "Create a merge commit": after the merge, the merge base of next and stable is that commit of next.

Before it builds the commit, it checks that each commit on stable since the last promotion is on next: named by a Forward-ported-from: <sha> or (cherry picked from commit <sha>) line on next, picked from next (its own such line names a commit of next), with the same patch on next, or with a change that next already holds. A commit that changes only version numbers is skipped: the version field of apps/*/package.json, and the version, minAppVersion and release entries of the generated apps/*/versions.json, manifest.json and versions.json. A missing commit stops the promotion: forward-port it first, or start the check after it with --since when next replaces it on purpose.`,
  )
  .strict()
  .wrap(null)
  .parse();

const STAT_LIMIT = 200;
const cwd = argv.cwd ?? (await getWorkspaceRoot(import.meta.dirname));
const git = $({ cwd, quiet: true });
const { remote, repo } = argv;
const nextRef = `refs/remotes/${remote}/${argv.next}`;
const stableRef = `refs/remotes/${remote}/${argv.stable}`;

await git`git fetch -q ${remote} ${`+refs/heads/${argv.next}:${nextRef}`} ${`+refs/heads/${argv.stable}:${stableRef}`}`;
const next = (await git`git rev-parse ${nextRef}`).stdout.trim();
const stable = (await git`git rev-parse ${stableRef}`).stdout.trim();

const commits = await forwardPortCheck({
  cwd,
  next,
  stable,
  ...(argv.since ? { since: argv.since } : {}),
});
if (commits.length > 0) {
  console.log(
    `Commits on ${argv.stable} since the last promotion:\n${forwardPortReport(commits)}`,
  );
}
const missing = commits.filter(({ status }) => status === "missing");
if (missing.length > 0) {
  console.error(
    `\npromote: ${missing.length} commit(s) on ${argv.stable} are not found on ${argv.next}. For each one, either forward-port it to ${argv.next} (a pull request whose commit carries Forward-ported-from: <sha>), or, when ${argv.next} replaces it on purpose, start the check after it with --since <commit>. Then promote again.`,
  );
  process.exit(1);
}

if (
  (await git({ nothrow: true })`git merge-base --is-ancestor ${next} ${stable}`)
    .exitCode === 0
) {
  console.log(
    `\n${argv.stable} already holds ${argv.next} at ${next.slice(0, 12)}; there is nothing to promote.`,
  );
  process.exit(0);
}

const short = next.slice(0, 12);
const title = `chore: promote next@${short} to stable`;
const versionFiles: string[] = [
  ...new Set<string>(
    Object.values(PUBLISHED_PLUGINS).map(({ versions }) => versions),
  ),
];
const index = (
  await git`git rev-parse --path-format=absolute --git-path promote-index`
).stdout.trim();
const indexed = $({
  cwd,
  quiet: true,
  env: { ...process.env, GIT_INDEX_FILE: index },
});
await indexed`git read-tree ${next}`;
const carried: string[] = [];
for (const path of versionFiles) {
  const show = async (rev: string) =>
    (await git({ nothrow: true })`git show ${`${rev}:${path}`}`).stdout;
  const onStable = await show(stable);
  if (onStable === "") continue;
  const { text, carried: versions } = carryReleaseVersions(
    (await show(next)) || "{}\n",
    onStable,
  );
  if (versions.length === 0) continue;
  const blob = (
    await git({ input: text })`git hash-object -w --stdin`
  ).stdout.trim();
  await indexed`git update-index --add --cacheinfo ${`100644,${blob},${path}`}`;
  carried.push(`${path}: ${versions.join(", ")}`);
}
const tree = (await indexed`git write-tree`).stdout.trim();
await indexed`rm -f ${index}`;
const promotion = (
  await git`git commit-tree ${tree} -p ${next} -p ${stable} -m ${title} -m ${`${PROMOTES_NEXT}: ${next}`}`
).stdout.trim();
const changed = (await git`git diff --name-only ${next} ${promotion}`).stdout
  .split("\n")
  .filter(Boolean);
if (changed.some((path) => !versionFiles.includes(path))) {
  console.error(
    `promote: the promotion commit differs from ${argv.next} outside the versions files: ${changed.join(", ")}.`,
  );
  process.exit(1);
}
if (carried.length > 0)
  console.log(
    `\nCarried the released versions that only ${argv.stable} lists:\n${carried.map((line) => `  ${line}`).join("\n")}`,
  );
const statLines = (await git`git diff --stat=120 ${stable} ${promotion}`).stdout
  .trimEnd()
  .split("\n");
const stat =
  statLines.length > STAT_LIMIT
    ? [...statLines.slice(0, STAT_LIMIT - 1), " …", statLines.at(-1)].join("\n")
    : statLines.join("\n");
const branch = `promote/${short}`;
const body = [
  `Promotes \`${argv.next}\` at ${next} to \`${argv.stable}\`. The tree of this pull request is the tree of that commit${carried.length > 0 ? ", with the released versions that only stable lists kept in its versions files" : ""}.`,
  "",
  "Merge it with **Create a merge commit**, not squash: then the merge base of next and stable is the promoted commit, and the next promotion compares from it.",
  "",
  ...(carried.length > 0
    ? [
        "Released versions that only stable lists, kept in the versions files:",
        "",
        ...carried.map((line) => `- ${line}`),
        "",
      ]
    : []),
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
  `\nPromotion commit ${promotion}: tree of ${argv.next} ${short}${carried.length > 0 ? " with the carried versions" : ""}, parents ${short} and ${stable.slice(0, 12)}.`,
);
if (argv.dryRun) {
  console.log(
    `Dry run: nothing pushed. A real run pushes it to ${branch} and opens the pull request "${title}" to ${argv.stable} in ${repo}.\n\n${body}`,
  );
  process.exit(0);
}

const open = await git({
  nothrow: true,
})`gh pr list --repo ${repo} --head ${branch} --base ${argv.stable} --state open --json url --jq .[].url`;
if (open.exitCode === 0 && open.stdout.trim() !== "") {
  console.log(
    `A promotion pull request for ${argv.next}@${short} is already open: ${open.stdout.trim()}. Merge it with "Create a merge commit", or close it and delete ${branch} to open a new one.`,
  );
  process.exit(0);
}
const pushed = await git({
  nothrow: true,
})`git push -q ${remote} ${`${promotion}:refs/heads/${branch}`}`;
if (pushed.exitCode !== 0) {
  console.error(
    `promote: the push of ${branch} to ${remote} failed: ${
      pushed.stderr
        .split("\n")
        .find((line) => /rejected|error|fatal/.test(line))
        ?.trim() ?? pushed.stderr.trim().split("\n").at(-1)
    }. When ${branch} is left from an earlier promotion of the same commit, delete it (git push ${remote} --delete ${branch}) and run again.`,
  );
  process.exit(1);
}
const url = (
  await git`gh pr create --repo ${repo} --base ${argv.stable} --head ${branch} --title ${title} --body ${body}`
).stdout.trim();
console.log(`Opened ${url}. Merge it with "Create a merge commit".`);
