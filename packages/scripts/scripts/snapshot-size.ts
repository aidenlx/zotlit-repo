#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { $ } from "zx";

import { largeSnapshots, largeSnapshotsMessage } from "#snapshot-size";

const { snapshots } = await yargs(hideBin(process.argv))
  .command("$0 [snapshots..]", "Fail when a snapshot is too large to review.")
  .positional("snapshots", {
    type: "string",
    array: true,
    default: [],
    describe: "the .snap files to check; none checks each tracked one",
  })
  .strict()
  .version(false)
  .parse();
const paths =
  snapshots.length > 0
    ? snapshots
    : (await $`git ls-files -z -- ${"*.snap"}`).stdout
        .split("\0")
        .filter(Boolean);
const files = [];
for (const path of paths) {
  const large = largeSnapshots(await readFile(path, "utf8"));
  if (large.length > 0) files.push({ path, large });
}
if (files.length > 0) {
  console.error(largeSnapshotsMessage(files));
  process.exitCode = 1;
}
