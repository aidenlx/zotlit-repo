import { inc, prerelease } from "semver";

import { regex } from "@zotlit/config/regex";

import type { NextVersion } from "./bump.ts";
import { nextVersion } from "./bump.ts";
import type { ReleaseLine } from "./lines.ts";
import { releaseLine } from "./lines.ts";

export const RELEASE_BASES = ["next", "stable"] as const;
export type ReleaseBase = (typeof RELEASE_BASES)[number];

export function isReleaseBase(value: string): value is ReleaseBase {
  return (RELEASE_BASES as readonly string[]).includes(value);
}

export function packBump(current: string, line: ReleaseLine): NextVersion {
  const next = nextVersion(
    current,
    line === "beta"
      ? inc(
          current,
          prerelease(current) === null ? "prepatch" : "prerelease",
          "beta",
        )
      : inc(current, prerelease(current) === null ? "patch" : "minor"),
  );
  if (next === null) throw new Error(`No ${line} version follows ${current}.`);
  return next;
}

export function recoverySteps(options: {
  base: ReleaseBase;
  branch: string;
  createPullRequest: string;
  pushed: boolean;
}): string {
  const { base, branch, createPullRequest, pushed } = options;
  return [
    `The version commit is on the local branch ${branch}${pushed ? " and on origin" : ""}, and you are on that branch. Fix the cause, then go on:`,
    ...(pushed ? [] : [`  git push -u origin ${branch}`]),
    `  ${createPullRequest}`,
    "Or start again: delete the branch, then run pnpm release.",
    `  git switch ${base} && git branch -D ${branch}`,
    ...(pushed ? [`  git push origin --delete ${branch}`] : []),
  ].join("\n");
}

export interface PlannedBump {
  product: string;
  display: string;
  current: string;
  next: string;
  reason?: string;
}

const COMMIT_LIMIT = 100;

export type NightlyResult =
  | { kind: "run"; conclusion: string; url: string; headSha: string }
  | { kind: "none" }
  | { kind: "error"; detail: string };

export function nightlyLine(
  name: string,
  base: ReleaseBase,
  result: NightlyResult,
): string {
  if (result.kind === "run")
    return `- ${name} on \`${base}\`: ${result.conclusion || "running"} on ${result.headSha.slice(0, 12)} (${result.url})`;
  if (result.kind === "none") return `- ${name}: no run on \`${base}\` yet.`;
  return `- ${name}: unknown, because \`gh run list\` failed. Run it to see the error.`;
}

export type ChangelogEntry =
  | { kind: "entry"; version: string; text: string }
  | { kind: "missing"; version: string }
  | { kind: "no-zotlit" };

export interface ProductCommits {
  display: string;
  since: string | undefined;
  subjects: readonly string[];
}

function commitList({ display, since, subjects }: ProductCommits): string[] {
  if (since === undefined)
    return [`${display}: no earlier release tag, so no commit list.`, ""];
  return [
    `<details><summary>${display}: commits since ${since} (${subjects.length})</summary>`,
    "",
    ...(subjects.length === 0
      ? ["None."]
      : subjects.slice(0, COMMIT_LIMIT).map((subject) => `- ${subject}`)),
    ...(subjects.length > COMMIT_LIMIT
      ? [`- and ${subjects.length - COMMIT_LIMIT} more`]
      : []),
    "",
    "</details>",
    "",
  ];
}

function changelogSection(changelog: ChangelogEntry): string {
  if (changelog.kind === "entry")
    return `From \`content/changelog/${changelog.version}.mdx\` of zotlit-site, with each interface label as its English text:\n\n${changelog.text.trim()}`;
  if (changelog.kind === "missing")
    return `The docs have no changelog entry for ZotLit ${changelog.version}. Write \`content/changelog/${changelog.version}.mdx\` and its \`zh-CN\` page in zotlit-site (the \`changelog-entry\` skill), and merge them to the same branch of zotlit-site before the merge.`;
  return "This release has no new ZotLit version, and the docs changelog has entries for ZotLit versions only. The commits below list the changes.";
}

export function releasePrBody(options: {
  base: ReleaseBase;
  bumps: readonly PlannedBump[];
  changelog: ChangelogEntry;
  commits: readonly ProductCommits[];
  evidence: readonly string[];
}): string {
  const { base, bumps, changelog, commits, evidence } = options;
  const rows = bumps.map(({ display, current, next, reason }) => {
    const line = releaseLine(next);
    return `| ${display} | ${current} | ${next} | ${line} | ${reason ?? "requested"} |`;
  });
  const sections = [
    "## Summary",
    "",
    `After this pull request merges into \`${base}\`, \`release.yml\` finds each version without a release tag and runs the release gate. When the maintainer approves the run in the environment \`release\`, it publishes these versions (each Obsidian plugin through npm trusted publishing with provenance and the shell commit and tag of its publish repository, the Zotero Companion through its GitHub release and update manifests, and the source tag here). An npm package gets the dist-tag of its line: \`latest\` for stable, \`beta\` for beta.`,
    "",
    "| Product | Current | Release | Line | Why |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "## Changelog",
    "",
    changelogSection(changelog),
    "",
    ...commits.flatMap(commitList),
    "## Evidence",
    "",
    "- The Release Check workflow of this pull request runs the release-only checks: the Obsidian guideline review, the Publish shell check and the Search Tokenizer in the Resource Pack. CI runs the tests.",
    ...evidence,
    "- The release gate leaves out the start-up measurement; `mise run startup` measures it on a desktop host.",
  ];
  return `${sections.join("\n")}\n`;
}

export type Messages = Readonly<Record<string, unknown>>;

function messageText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return undefined;
  const match = (value[0] as { match?: Record<string, string> } | undefined)
    ?.match;
  return match === undefined ? undefined : Object.values(match).at(-1);
}

const MESSAGE_CALL = regex(
  'm(?:\\.(\\w+)|\\["([^"]+)"\\])\\((?:\\{([^}]*)})?\\)',
  "g",
);

function messageValues(args: string | undefined): Map<string, string> {
  const values = new Map<string, string>();
  for (const [, name = "", value = ""] of (args ?? "").matchAll(
    regex("(\\w+)\\s*:\\s*([^,]+)", "g"),
  ))
    values.set(name, value.trim().replaceAll(/^["']|["']$/g, ""));
  return values;
}

function lookup(messages: Messages, key: string): unknown {
  if (key in messages) return messages[key];
  let value: unknown = messages;
  for (const part of key.split(".")) {
    if (typeof value !== "object" || value === null) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function resolveMessages(text: string, messages: Messages): string {
  return text.replaceAll(MESSAGE_CALL, (...match: (string | undefined)[]) => {
    const [, dotted, quoted, args] = match;
    const key = dotted ?? quoted ?? "";
    const template = messageText(lookup(messages, key));
    if (template === undefined) return `\`${key}\``;
    const values = messageValues(args);
    return template.replaceAll(
      regex("\\{(\\w+)}", "g"),
      (placeholder, name: string) => values.get(name) ?? placeholder,
    );
  });
}

export function changelogText(mdx: string, messages: Messages): string {
  const settings = messageText(messages.docs_settings) ?? "Settings";
  return resolveMessages(
    mdx.replace(/^---\n[\s\S]*?\n---\n/, "").replaceAll(/^import .*\n/gm, ""),
    messages,
  )
    .replaceAll(
      regex("<(?:UiLabel|Command)\\b[^>]*?name=\\{([^}]*)}[^>]*/>", "g"),
      "**$1**",
    )
    .replaceAll(regex("<Command\\b[^>]*>([^<]*)</Command>", "g"), "**$1**")
    .replaceAll(regex("<SettingsPath\\b([^>]*)/>", "g"), (_, props: string) => {
      const prop = (name: string) =>
        regex(`${RegExp.escape(name)}=(?:\\{([^}]*)}|"([^"]*)")`).exec(props);
      const part = (name: string) => {
        const found = prop(name);
        return found ? (found[1] ?? found[2]) : undefined;
      };
      return `**${[
        settings,
        part("plugin") ?? "ZotLit",
        part("page"),
        part("setting"),
      ]
        .filter((segment) => segment !== undefined)
        .join(" > ")}**`;
    })
    .replaceAll(regex('<Callout\\b[^>]*?title="([^"]*)"[^>]*>', "g"), "**$1**")
    .replaceAll(/<\/?Callout\b[^>]*>/g, "");
}

export function changeSubjects(log: string): string[] {
  return log
    .split("\n")
    .filter((subject) => /^(?:feat|fix|perf)(?:\([^)]*\))?!?:/.test(subject));
}
