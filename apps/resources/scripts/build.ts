#!/usr/bin/env node
import { join, resolve } from "node:path";

import packageJson from "@zotlit/resources/package.json" with { type: "json" };
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import type { PackDescription } from "@zotlit/scripts/shell/pack-build";
import { buildPack } from "@zotlit/scripts/shell/pack-build";
import {
  ZOTLIT_PACK_SCRIPTS_ENV,
  zotlitPackSources,
} from "@zotlit/scripts/shell/zotlit-pack-entries";
import { treeBuild } from "@zotlit/search-tokenizer/libraries.ts";

import { resourcePackContents } from "./pack.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const workspaceRoot = await getWorkspaceRoot(packageRoot);
const modules = join(packageRoot, "node_modules", "@zotlit");
const searchTokenizer = join(modules, "search-tokenizer");
const tree = treeBuild({ directory: join(searchTokenizer, "libraries") });

export const pack: PackDescription = {
  plugin: "resources",
  packageRoot,
  packageJson,
  helpSourceLines: [
    "Each Pack Entry comes from its installed upstream package and must equal its pin: the citation",
    "module and the outline model from package.json (packEntries), the Search Tokenizer and Native Addon entries",
    "from the Tokenizer Build in packages/search-tokenizer/libraries/, at the version of this pack.",
    "production also packs the worker scripts, the Lua filter and the Language Packs that the production",
    "build of ZotLit writes to dist/pack-entries/;",
    `development leaves them in the main.js of ZotLit, or with ${ZOTLIT_PACK_SCRIPTS_ENV}=1 packs those of dist/pack-entries-dev/.`,
  ],
  contents: async (pins, mode) => {
    if (tree.build?.local)
      console.log(
        `Tokenizer Build: a local build for the source digest ${tree.build.digest}, not for a release`,
      );
    return resourcePackContents({
      pins,
      zotlit: await zotlitPackSources(
        join(workspaceRoot, "apps/obsidian"),
        mode,
      ),
      citeproc: join(modules, "citeproc"),
      pdfOutline: join(modules, "pdf-outline"),
      searchTokenizer,
      tree,
    });
  },
};

if (import.meta.main) await buildPack(pack);
