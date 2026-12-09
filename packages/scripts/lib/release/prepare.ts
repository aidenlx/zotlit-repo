import { inc, prerelease } from "semver";

import type { ReleaseLine } from "./lines.ts";
import { NPM_DIST_TAG, releaseLine } from "./lines.ts";

export const RELEASE_BASES = ["next", "stable"] as const;
export type ReleaseBase = (typeof RELEASE_BASES)[number];

export function isReleaseBase(value: string): value is ReleaseBase {
  return (RELEASE_BASES as readonly string[]).includes(value);
}

export function packBump(current: string, line: ReleaseLine): string {
  const next =
    line === "beta"
      ? inc(
          current,
          prerelease(current) === null ? "prepatch" : "prerelease",
          "beta",
        )
      : inc(current, prerelease(current) === null ? "patch" : "minor");
  if (next === null) throw new Error(`No ${line} version follows ${current}.`);
  return next;
}

export interface PlannedBump {
  product: string;
  display: string;
  current: string;
  next: string;
  reason?: string;
}

const COMMIT_LIMIT = 100;

export interface RunEvidence {
  name: string;
  conclusion: string;
  url: string;
  headSha: string;
}

export function releasePrBody(options: {
  base: ReleaseBase;
  bumps: readonly PlannedBump[];
  changelog: { version: string; text: string } | undefined;
  commits: readonly string[];
  evidence: readonly RunEvidence[];
}): string {
  const { base, bumps, changelog, commits, evidence } = options;
  const rows = bumps.map(({ display, current, next, reason }) => {
    const line = releaseLine(next);
    return `| ${display} | ${current} | ${next} | ${line} (npm \`${NPM_DIST_TAG[line]}\`) | ${reason ?? "requested"} |`;
  });
  const sections = [
    "## Summary",
    "",
    `Merging this pull request into \`${base}\` publishes these versions: \`release.yml\` runs on the push, finds each version without a release tag, runs the release gate and publishes it (npm trusted publishing with provenance, the shell commit and tag of each publish repository, and the source tag here).`,
    "",
    "| Product | Current | Release | Line | Why |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "## Changelog",
    "",
    changelog === undefined
      ? `The docs have no changelog entry for this version. Write \`apps/docs/content/changelog/<version>.mdx\` and its \`zh-CN\` page (the \`changelog-entry\` skill) before the merge.`
      : `From \`apps/docs/content/changelog/${changelog.version}.mdx\`:\n\n${changelog.text.trim()}`,
    "",
    `<details><summary>Commits since the last release (${commits.length})</summary>`,
    "",
    ...(commits.length === 0
      ? ["None."]
      : commits.slice(0, COMMIT_LIMIT).map((subject) => `- ${subject}`)),
    ...(commits.length > COMMIT_LIMIT
      ? [`- and ${commits.length - COMMIT_LIMIT} more`]
      : []),
    "",
    "</details>",
    "",
    "## Evidence",
    "",
    "- The Release Check workflow of this pull request runs the release-only checks: the Obsidian guideline review, the Publish shell check and the Search Tokenizer in the Resource Pack. CI runs the tests.",
    ...(evidence.length === 0
      ? [`- No nightly run on \`${base}\` was found.`]
      : evidence.map(
          ({ name, conclusion, url, headSha }) =>
            `- ${name}: ${conclusion} on ${headSha.slice(0, 12)} (${url})`,
        )),
    "- The release gate leaves out the start-up measurement; `mise run startup` measures it on a desktop host.",
  ];
  return `${sections.join("\n")}\n`;
}

export function changelogText(mdx: string): string {
  return mdx
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .replaceAll(/^import .*\n/gm, "");
}

export function changeSubjects(log: string): string[] {
  return log
    .split("\n")
    .filter((subject) => /^(feat|fix|perf)(\([^)]*\))?!?:/.test(subject));
}
