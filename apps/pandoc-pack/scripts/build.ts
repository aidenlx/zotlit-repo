#!/usr/bin/env node
import { join, resolve } from "node:path";

import { buildPack } from "@zotlit/scripts/shell/pack-build";

import { pandocPackContents } from "./pack.ts";

const packageRoot = resolve(import.meta.dirname, "..");

await buildPack({
  plugin: "pandoc",
  packageRoot,
  helpSourceLines: [
    "The Pandoc Engine comes from the installed pandoc-wasm and must equal its pin in package.json (packEntries).",
  ],
  contents: (pins) =>
    pandocPackContents(pins, join(packageRoot, "node_modules", "pandoc-wasm")),
});
