#!/usr/bin/env node
import { resolve } from "node:path";

import { buildPack } from "@zotlit/scripts/shell/pack-build";

import { pandocPackContents } from "./pack.ts";
import { pandocRelease } from "./pandoc-release.ts";

const packageRoot = resolve(import.meta.dirname, "..");

await buildPack({
  plugin: "pandoc",
  packageRoot,
  helpSourceLines: [
    "The Pandoc Engine comes from the official Pandoc release and must equal its pin in package.json (packEntries).",
  ],
  contents: async (pins) => pandocPackContents(pins, await pandocRelease()),
});
