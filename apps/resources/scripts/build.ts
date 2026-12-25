#!/usr/bin/env node
import { join, resolve } from "node:path";

import { buildPack } from "@zotlit/scripts/shell/pack-build";
import { treeBuild } from "@zotlit/search-tokenizer/libraries.ts";

import { resourcePackContents } from "./pack.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const modules = join(packageRoot, "node_modules", "@zotlit");
const searchTokenizer = join(modules, "search-tokenizer");
const tree = treeBuild({ directory: join(searchTokenizer, "libraries") });

await buildPack({
  plugin: "resources",
  packageRoot,
  helpSourceLines: [
    "Each Pack Entry comes from its installed upstream package and must equal its pin: the outline",
    "model from package.json (packEntries), the Search Tokenizer entries from the Tokenizer Build",
    "in packages/search-tokenizer/libraries/, at the version of this pack.",
  ],
  contents: (pins) => {
    if (tree.build?.local)
      console.log(
        `Search Tokenizer: a local build for the source digest ${tree.build.digest}, not for a release`,
      );
    return resourcePackContents({
      pins,
      pdfOutline: join(modules, "pdf-outline"),
      pdfReader: join(modules, "pdf-reader"),
      pdfjs: join(modules, "pdfjs"),
      searchTokenizer,
      tree,
    });
  },
});
