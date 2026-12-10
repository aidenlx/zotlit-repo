#!/usr/bin/env node
import type { PublishedPlugin } from "#shell/plugins";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { getWorkspaceRoot } from "#package-roots";
import { PRODUCTS } from "#release/lines";
import {
  productProblems,
  RELEASE_WORKFLOW,
  releaseWorkflowProblems,
  runExpressionProblems,
  SHELL_RUN_VALUES,
} from "#release/workflow";
import { shellReleaseWorkflow } from "#shell/generate";
import { PUBLISHED_PLUGINS } from "#shell/plugins";

const root = await getWorkspaceRoot(import.meta.dirname);
const release = await readFile(join(root, RELEASE_WORKFLOW), "utf8");
const problems = [
  ...productProblems(PUBLISHED_PLUGINS, PRODUCTS),
  ...[
    ...releaseWorkflowProblems(release, Object.keys(PRODUCTS)),
    ...runExpressionProblems(release),
  ].map((problem) => `${RELEASE_WORKFLOW}: ${problem}`),
];
for (const [name, plugin] of Object.entries<PublishedPlugin>(PUBLISHED_PLUGINS))
  for (const problem of runExpressionProblems(
    await shellReleaseWorkflow(plugin),
    SHELL_RUN_VALUES,
  ))
    problems.push(
      `the release workflow of the ${name} shell (packages/scripts/lib/shell/generate.ts, templates/${plugin.profile.templates.releaseWorkflow}): ${problem}`,
    );
for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exitCode = 1;
