#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, posix } from "node:path";

import { manifestSourceErrors } from "#obsidian-manifest";
import { getWorkspaceRoot } from "#package-roots";
import { packVersionProblem, PRODUCTS } from "#release/lines";
import { PUBLISHED_PLUGINS } from "#shell/plugins";

const root = await getWorkspaceRoot(import.meta.dirname);
const readJson = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(path, "utf8"));
const { version: obsidianTypes } = (await readJson(
  createRequire(join(root, "package.json")).resolve("obsidian/package.json"),
)) as { version: string };

const versionOf = async (product: keyof typeof PRODUCTS) =>
  (
    (await readJson(join(root, PRODUCTS[product].app, "package.json"))) as {
      version: string;
    }
  ).version;
const problem = packVersionProblem({
  obsidian: await versionOf("obsidian"),
  resources: await versionOf("resources"),
});
if (problem !== null) {
  console.error(problem);
  process.exitCode = 1;
}

for (const { app } of Object.values(PUBLISHED_PLUGINS)) {
  const file = posix.join(app, "package.json");
  const data = await readJson(join(root, file));
  for (const error of manifestSourceErrors({ file, data, obsidianTypes })) {
    console.error(error);
    process.exitCode = 1;
  }
}
