import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { regex } from "@zotlit/config/regex";

import { SCOPE_CASES } from "./spec.ts";

const DOCS = [
  "docs/fixture.md",
  "packages/scripts/GLOSSARY.md",
  "policies/fixture-pages.md",
  "packages/e2e/AGENTS.md",
  "packages/plugin-services/AGENTS.md",
  "packages/item-query/AGENTS.md",
  ".agents/skills/zotero-rdp-debug/SKILL.md",
  ".agents/skills/obsidian-debug/SKILL.md",
  ".agents/skills/obsidian-debug/host.md",
  ".agents/skills/obsidian-debug/gotchas.md",
  ".agents/skills/verify-zotlit-plugin/SKILL.md",
  "GLOSSARY-MAP.md",
];

const MENTIONS = {
  "pnpm fixture command": regex(
    "(?:pnpm fixture|\\bfixture\\.ts)[ \\t]+(?<name>[a-z][\\w-]*)",
    "g",
  ),
  "pnpm e2e project": regex("--project[= ](?<name>[\\w-]+)", "g"),
  "environment variable": regex("\\b(?<name>ZOTLIT_[A-Z0-9_]+)", "g"),
  "mise task": regex("\\bmise run (?<name>[a-z][\\w:-]*)", "g"),
};
const MISE_TASK = regex('^\\[tasks\\."?(?<name>[^"\\]]+)"?\\]$', "gm");

export type DocNames = Record<keyof typeof MENTIONS, ReadonlySet<string>>;

export async function readDocNames(root: string): Promise<DocNames> {
  const run = (command: string, args: string[]) =>
    execFileSync(command, args, { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
  const { default: e2e } = (await import(
    pathToFileURL(join(root, "packages/e2e/vitest.config.ts")).href
  )) as { default: { test: { projects: { test: { name: string } }[] } } };
  return {
    "pnpm fixture command": new Set([
      ...run(process.execPath, [
        "packages/scripts/scripts/fixture.ts",
        "--get-yargs-completions",
        "fixture.ts",
        "",
      ]),
      ...SCOPE_CASES.map(({ id }) => id),
    ]),
    "pnpm e2e project": new Set(
      e2e.test.projects.map((project) => project.test.name),
    ),
    "environment variable": new Set(
      run("git", [
        "grep",
        "-hoE",
        "[\"'.]ZOTLIT_[A-Z0-9_]+",
        "--",
        "*.ts",
        "*.mjs",
        ":!*.test.ts",
      ]).map((match) => match.slice(1)),
    ),
    "mise task": new Set(
      readFileSync(join(root, "mise.toml"), "utf8")
        .matchAll(MISE_TASK)
        .map((match) => match.groups!.name!),
    ),
  };
}

export function checkFixtureDocNames(
  names: DocNames,
  read: (path: string) => string,
): { checked: number; problems: string[] } {
  let checked = 0;
  const problems: string[] = [];
  for (const path of DOCS) {
    for (const [index, line] of read(path).split("\n").entries()) {
      for (const [kind, mention] of Object.entries(MENTIONS)) {
        const valid = names[kind as keyof DocNames];
        for (let match; (match = mention.exec(line));) {
          const { name } = match.groups;
          checked += 1;
          if (!valid.has(name))
            problems.push(
              `${path}:${index + 1} names the ${kind} "${name}", which does not exist. Use one of: ${[...valid].toSorted().join(", ")}.`,
            );
        }
      }
    }
  }
  return { checked, problems };
}
