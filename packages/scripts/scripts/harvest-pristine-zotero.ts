#!/usr/bin/env node
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { harvestPristineZotero } from "#fixture/harvest";
import pin from "#pristine-zotero.json" with { type: "json" };

const { output } = await yargs(hideBin(process.argv))
  .usage(
    "$0 --output <folder>\n\nStart Zotero on an empty data directory, and write what it makes to pristine-zotero.tgz, the package @zotlit/pristine-zotero.",
  )
  .option("output", {
    type: "string",
    requiresArg: true,
    demandOption: true,
    describe: "the folder that gets the tarball",
  })
  .epilogue(
    "packages/e2e/src/harvest-pristine-zotero.ts runs this in the Run Container image, with the Zotero release of packages/scripts/upstream/pristine-zotero/zotero.json. docs/fixture.md tells how to raise the release.",
  )
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();

const stage = await mkdtemp(join(tmpdir(), "zotlit-pristine-zotero-"));
try {
  const zotero = await harvestPristineZotero(stage);
  if (zotero.version !== pin.version)
    throw new Error(
      `Zotero ${zotero.version} made the database, and zotero.json pins ${pin.version}.`,
    );
  await copyFile(
    join(import.meta.dirname, "../upstream/pristine-zotero/NOTICE"),
    join(stage, "NOTICE"),
  );
  const manifest = {
    name: "@zotlit/pristine-zotero",
    version: `0.0.0-zotero.${zotero.version}`,
    description:
      "The database and the citation styles that the first run of Zotero makes, to build the test libraries of ZotLit from",
    license: "SEE LICENSE IN NOTICE",
    repository: {
      type: "git",
      url: "git+https://github.com/aidenlx/zotlit-repo.git",
      directory: "packages/scripts/upstream/pristine-zotero",
    },
    zotero: {
      ...zotero,
      harvestedAt: Temporal.Now.instant().toString({ smallestUnit: "second" }),
    },
  };
  await writeFile(
    join(stage, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  const tarball = resolve(output, "pristine-zotero.tgz");
  await promisify(execFile)("pnpm", ["pack", "--out", tarball], { cwd: stage });
  console.log(`${tarball}: ${JSON.stringify(manifest.zotero)}`);
} finally {
  await rm(stage, { recursive: true, force: true });
}
