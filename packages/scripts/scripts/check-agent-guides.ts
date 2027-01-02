#!/usr/bin/env node
import type { SkillLockEntry } from "#agent-guide-size";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "zx";

import { checkAgentDocs } from "#agent-docs";
import { checkGlossaryMap, checkPolicyLists } from "#agent-guide-policy";
import { checkSkill, coversSkill, SKILL_CEILINGS } from "#agent-guide-size";
import { checkFixtureDocNames, readDocNames } from "#fixture/doc-names";
import { checkFixturePages } from "#fixture/vault-pages";
import { getWorkspaceRoot } from "#package-roots";
import { checkReadmeDisclosures } from "#readme-disclosures";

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
  "packages/db/ZOTERO_SCHEMA.md",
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
  structure: {
    claudeImports: true,
    featureRecipes: {
      folder: ".agents/skills/verify-zotlit-plugin/features",
      tools: ["mise run walk", "pnpm e2e:mobile"],
    },
    noAdrs: true,
    noSubmodules: true,
  },
});
for (const notice of result.notices) console.error(notice);
failures.push(...result.failures);

const readText = (path: string) => readFileSync(join(root, path), "utf8");
const fixtureNames = checkFixtureDocNames(await readDocNames(root), readText);
failures.push(
  ...fixtureNames.problems,
  ...checkGlossaryMap(readText("GLOSSARY-MAP.md"), result.files),
  ...checkPolicyLists(result.files, readText),
  ...checkFixturePages(result.files, readText),
  ...checkReadmeDisclosures(readText("README.md")),
);

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
} else {
  console.log(
    `check-agent-guides: ${skills.length} skills, none above its limit or ceiling; ${result.docs} agent docs, no broken link or path; ${fixtureNames.checked} names in the Fixture docs, all in the code.`,
  );
}
