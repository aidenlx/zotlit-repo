#!/usr/bin/env node
import type { SkillLockEntry } from "#agent-guide-size";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, matchesGlob } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { checkAgentDocs } from "#agent-docs";
import { checkSkill, coversSkill, SKILL_LIMIT } from "#agent-guide-size";

const DOC_GLOBS = [
  "**/AGENTS.md",
  "**/CLAUDE.md",
  "**/CODING_STANDARDS.md",
  "**/CONTRIBUTING.md",
  "**/DESIGN.md",
  "**/GLOSSARY.md",
  "**/GLOSSARY-MAP.md",
  "**/HANDOFF.md",
  "**/README.md",
  "**/policies/**/*.md",
  "**/.agents/**/*.md",
  ".claude/**/*.md",
  ".github/*.md",
  "docs/**/*.md",
  "apps/*/docs/**/*.md",
];

const PATH_ROOTS = [
  ".agents",
  ".claude",
  ".github",
  "apps",
  "content",
  "docs",
  "messages",
  "migrations",
  "packages",
  "patches",
  "policies",
  "public",
  "scripts",
  "seed",
  "skills",
  "src",
  "test",
];

const options = await yargs(hideBin(process.argv))
  .scriptName("zotlit-agent-docs")
  .usage(
    "$0 [--ignore-links-outside-root] [--feature-recipes <folder> --feature-tool <tool>]\n\nCheck the agent docs and the skills of the repository in the working folder: links, backticked paths, the structure of the guides and the length of each SKILL.md.",
  )
  .option("ignore-links-outside-root", {
    type: "boolean",
    default: false,
    describe: "accept a link to a file of another repository",
  })
  .option("feature-recipes", {
    type: "string",
    requiresArg: true,
    implies: "feature-tool",
    describe: "the folder of the feature recipes of a verify skill",
  })
  .option("feature-tool", {
    type: "string",
    requiresArg: true,
    implies: "feature-recipes",
    describe: 'the tool in the heading "Driving it with <tool>" of each recipe',
  })
  .parserConfiguration({ "duplicate-arguments-array": false })
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();

const root = process.cwd();
const { featureRecipes: folder, featureTool: tool } = options;
const { failures, notices, docs, files } = checkAgentDocs(root, {
  docGlobs: DOC_GLOBS,
  pathRoots: PATH_ROOTS,
  includeUntracked: true,
  ignoreLinksOutsideRoot: options.ignoreLinksOutsideRoot,
  structure: {
    claudeImports: true,
    noAdrs: true,
    noSubmodules: true,
    featureRecipes: folder && tool ? { folder, tools: [tool] } : undefined,
  },
});
const lockFile = join(root, "skills-lock.json");
const { skills: lock } = (
  existsSync(lockFile)
    ? JSON.parse(readFileSync(lockFile, "utf8"))
    : { skills: {} }
) as { skills: Record<string, SkillLockEntry> };
const skills = files.filter(
  (path) =>
    matchesGlob(path, ".agents/skills/*/SKILL.md") &&
    coversSkill(basename(dirname(path)), lock),
);
const problems = [
  ...failures,
  ...skills.flatMap((path) => {
    const result = checkSkill(
      path,
      readFileSync(join(root, path), "utf8"),
      undefined,
    );
    return result.ok ? [] : [result.message];
  }),
];

for (const notice of notices) console.error(notice);
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else
  console.log(
    `agent-docs: ${docs} agent docs, no broken link or path; ${skills.length} skills, none above the limit of ${SKILL_LIMIT} words.`,
  );
