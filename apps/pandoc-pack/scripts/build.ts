#!/usr/bin/env node
import { resolve } from "node:path";

import { buildPack } from "@zotlit/scripts/shell/pack-build";

import { pandocPackContents } from "./pack.ts";
import { pandocRelease } from "./pandoc-release.ts";
import { exportWorkerScript } from "./worker.ts";

const packageRoot = resolve(import.meta.dirname, "..");

await buildPack({
  plugin: "pandoc",
  packageRoot,
  helpSourceLines: [
    "The Pandoc Engine comes from the official Pandoc release and must equal its pin in package.json (packEntries).",
    "The script of the export worker comes from src/worker/ and must equal its pin too: when you change it, raise the version of the pin and take the hash that the build prints.",
  ],
  contents: async (pins) =>
    pandocPackContents(pins, {
      releaseDir: await pandocRelease(),
      workerScript: await exportWorkerScript(),
    }),
});
