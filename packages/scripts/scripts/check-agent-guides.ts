#!/usr/bin/env node
import type { SkillLockEntry } from "#agent-guide-size";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "zx";

import { affectedBase, DEFAULT_AFFECTED_REF } from "#affected-base";
import { checkAgentDocs } from "#agent-docs";
import { checkGlossaryMap, checkPolicyLists } from "#agent-guide-policy";
import { checkSkill, coversSkill, SKILL_CEILINGS } from "#agent-guide-size";
import { checkFixturePages } from "#fixture/vault-pages";
import { getWorkspaceRoot } from "#package-roots";

const DOC_REFERENCE_BASELINE: ReadonlySet<string> = new Set([
  "apps/obsidian/docs/adr/0087-annotation-drafts-and-pending-writes-stay-in-memory-per-field.md -> ../../../docs/content/docs/how-to/edit-pdf-annotations.mdx",
  "docs/adr/0015-template-contract-artifacts-generate-from-ts-types.md -> apps/docs/src/lib/template-contract/generated/page-model.json",
  "docs/adr/0015-template-contract-artifacts-generate-from-ts-types.md -> apps/docs/src/lib/template-contract/sections.ts",
  "docs/adr/0020-obsidian-guideline-review-runs-on-eslint-at-release.md -> packages/plugin-review",
  "docs/adr/0100-the-web-template-workbench-is-retired.md -> apps/docs",
]);

const DOC_GLOBS = [
  "**/AGENTS.md",
  "**/CLAUDE.md",
  "**/CODING_STANDARDS.md",
  "**/CONTRIBUTING.md",
  "**/GLOSSARY.md",
  "**/GLOSSARY-MAP.md",
  "**/README.md",
  "policies/**/*.md",
  "**/policies/**/*.md",
  "docs/**/*.md",
  ".agents/**/*.md",
  ".claude/**/*.md",
  "apps/*/docs/**/*.md",
  "skills/*/SKILL.md",
  "**/DESIGN.md",
  "**/models/MANIFEST.md",
  "packages/db/drizzle/ZOTERO_MIGRATION.md",
  ".github/*.md",
];

const PATH_ROOTS = [
  "apps",
  "packages",
  "docs",
  "policies",
  ".agents",
  "skills",
  "scripts",
];

const root = await getWorkspaceRoot(import.meta.dirname);
const failures: string[] = [];

const lock = (
  JSON.parse(await readFile(join(root, "skills-lock.json"), "utf8")) as {
    skills: Record<string, SkillLockEntry>;
  }
).skills;
const skills = (
  await $({
    cwd: root,
    quiet: true,
  })`git ls-files -- ${":(glob).agents/skills/*/SKILL.md"}`
).stdout
  .split("\n")
  .filter(Boolean)
  .flatMap((path) => {
    const name = path.split("/")[2];
    return name !== undefined && coversSkill(name, lock)
      ? [{ path, name }]
      : [];
  });

for (const name of Object.keys(SKILL_CEILINGS)) {
  if (!skills.some((skill) => skill.name === name))
    failures.push(
      `${name} is in SKILL_CEILINGS but is not a tracked skill that this repository edits: remove it from SKILL_CEILINGS.`,
    );
}
for (const { path, name } of skills) {
  const text = await readFile(join(root, path), "utf8");
  const result = checkSkill(path, text, SKILL_CEILINGS[name]);
  if (!result.ok) failures.push(result.message);
  else if (result.note) console.log(result.note);
}

const result = checkAgentDocs(root, {
  docGlobs: DOC_GLOBS,
  pathRoots: PATH_ROOTS,
  baseline: {
    keys: DOC_REFERENCE_BASELINE,
    file: "packages/scripts/scripts/check-agent-guides.ts",
  },
  structure: {
    claudeImports: true,
    featureRecipes: {
      folder: ".agents/skills/verify-zotlit-plugin/features",
      tools: ["mise run walk", "pnpm e2e:mobile"],
    },
    noSubmodules: true,
  },
});
for (const notice of result.notices) console.error(notice);
failures.push(...result.failures);

const adrPaths = ":(glob)**/docs/adr/**";
const git = $({ cwd: root, quiet: true });
const base = await affectedBase(root);
if (!base) {
  const message = `No merge base with ${DEFAULT_AFFECTED_REF}. Fetch the base branch to check committed ADRs.`;
  if (process.env.GITHUB_ACTIONS === "true") failures.push(message);
  else console.warn(message);
}
const added =
  await git`git diff --cached ${base ?? "HEAD"} --no-renames --diff-filter=A --name-only -z -- ${adrPaths}`;
const untracked =
  await git`git ls-files --others --exclude-standard -z -- ${adrPaths}`;
for (const path of (added.stdout + untracked.stdout)
  .split("\0")
  .filter(Boolean))
  failures.push(
    `${path} is a new ADR. Put the reason in the pull request and enforce the decision in code. Cross-repository decisions belong in ZotLit Home.`,
  );

const readText = (path: string) => readFileSync(join(root, path), "utf8");
failures.push(
  ...checkGlossaryMap(readText("GLOSSARY-MAP.md"), result.files),
  ...checkPolicyLists(result.files, readText),
  ...checkFixturePages(result.files, readText),
);

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
} else {
  console.log(
    `check-agent-guides: ${skills.length} skills, none above its limit or ceiling; ${result.docs} agent docs, no broken link or path outside DOC_REFERENCE_BASELINE.`,
  );
}
