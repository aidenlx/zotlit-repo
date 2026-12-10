#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { getWorkspaceRoot } from "#package-roots";
import { PRODUCTS } from "#release/lines";
import {
  credentialProblems,
  GITHUB_DIR,
  productProblems,
  RELEASE_WORKFLOW,
  releaseWorkflowProblems,
} from "#release/workflow";
import { PUBLISHED_PLUGINS } from "#shell/plugins";

const github = join(await getWorkspaceRoot(import.meta.dirname), GITHUB_DIR);
const read = (name: string) => readFileSync(join(github, name), "utf8");
const at = (name: string) => (problem: string) =>
  `${GITHUB_DIR}/${name}: ${problem}`;
const problems = [
  ...productProblems(PUBLISHED_PLUGINS, PRODUCTS),
  ...releaseWorkflowProblems(read(RELEASE_WORKFLOW), Object.keys(PRODUCTS)).map(
    at(RELEASE_WORKFLOW),
  ),
  ...readdirSync(github, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.ya?ml$/.test(name))
    .flatMap((name) => credentialProblems(read(name)).map(at(name))),
];
for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exitCode = 1;
