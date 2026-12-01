#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { $ } from "zx";

import { largeSnapshots, largeSnapshotsMessage } from "#snapshot-size";

const given = process.argv.slice(2);
const paths =
  given.length > 0
    ? given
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
