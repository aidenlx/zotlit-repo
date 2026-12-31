#!/usr/bin/env node
import { globSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { $ } from "zx";

import { getWorkspaceRoot } from "#package-roots";
import { readSiteNames } from "#site-check";

const FILES = [
  "LICENSE",
  "messages/*.json",
  "packages/db/src/contract/generated/ir.json",
  "packages/item-query/generated/query.schema.json",
  "packages/query-views/src/worker/item-query/contract-version.json",
  "project.inlang/settings.json",
  "skills/*/SKILL.md",
  "skills/*/agents/openai.yaml",
];

const { output } = await yargs(hideBin(process.argv))
  .usage(
    "$0 --output <folder>\n\nPack the files that zotlit-site reads, at their repository paths, as site-data.tgz. site-names.json holds the template fields and the query functions that the site manifest lists, from the function that the site check runs. gitHead of its package.json is the commit of this checkout.",
  )
  .option("output", {
    type: "string",
    requiresArg: true,
    demandOption: true,
    describe: "the folder that gets the tarball",
  })
  .epilogue(
    "A push to next or stable that changes one of the files uploads the tarball to https://packages.zotlit.com/site-data/<commit SHA>.tgz. For a branch that has no merge yet, push it and run: gh workflow run publish-packages.yml --ref <branch> -f dry-run=false",
  )
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();

const root = await getWorkspaceRoot(import.meta.dirname);
const commit = (
  await $({ cwd: root, quiet: true })`git rev-parse HEAD`
).stdout.trim();
const work = await mkdtemp(join(tmpdir(), "zotlit-site-data-"));
try {
  const stage = join(work, "package");
  for (const pattern of FILES) {
    const files = globSync(pattern, { cwd: root });
    if (files.length === 0) throw new Error(`No file matches ${pattern}.`);
    for (const file of files) await cp(join(root, file), join(stage, file));
  }
  const { templateFields, queryFunctions } = await readSiteNames(
    stage,
    "Add it to FILES of pack-site-data.ts.",
  );
  await writeFile(
    join(stage, "site-names.json"),
    `${JSON.stringify({ templateFields: [...templateFields], queryFunctions: [...queryFunctions] }, null, 2)}\n`,
  );
  await writeFile(
    join(stage, "package.json"),
    `${JSON.stringify(
      {
        name: "@zotlit/site-data",
        version: `0.0.0-g${commit.slice(0, 12)}`,
        description:
          "The messages, template contract, Query Schema and agent skills of ZotLit that zotlit.com shows.",
        license: "AGPL-3.0-or-later",
        repository: {
          type: "git",
          url: "git+https://github.com/aidenlx/zotlit-repo.git",
        },
        gitHead: commit,
      },
      null,
      2,
    )}\n`,
  );
  const packed = join(work, "packed");
  await $({ cwd: stage, quiet: true })`pnpm pack --pack-destination ${packed}`;
  const [tarball] = await readdir(packed);
  await mkdir(output, { recursive: true });
  const file = join(output, "site-data.tgz");
  await cp(join(packed, tarball!), file);
  console.log(`${file}: ${(await stat(file)).size} bytes, commit ${commit}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
