#!/usr/bin/env node
import { join, resolve } from "node:path";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import { buildPack } from "@zotlit/scripts/shell/pack-build";
import { PACK_ENTRY_APPS } from "@zotlit/scripts/shell/plugins";
import {
  readZotLitPackEntries,
  ZOTLIT_PACK_SCRIPTS_ENV,
} from "@zotlit/scripts/shell/zotlit-pack-entries";
import { treeBuild } from "@zotlit/search-tokenizer/libraries.ts";

import { resourcePackContents } from "./pack.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const workspaceRoot = await getWorkspaceRoot(packageRoot);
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
    "production also packs the worker scripts, the Lua filter and the Language Packs that the production",
    "builds of ZotLit and ZotLit Reader write to dist/pack-entries/, at the version of each plugin;",
    `development leaves them in the main.js of each plugin, or with ${ZOTLIT_PACK_SCRIPTS_ENV}=1 packs those of dist/pack-entries-dev/.`,
  ],
  contents: async (pins, mode) => {
    if (tree.build?.local)
      console.log(
        `Search Tokenizer: a local build for the source digest ${tree.build.digest}, not for a release`,
      );
    const zotlit =
      mode === "development" && process.env[ZOTLIT_PACK_SCRIPTS_ENV] !== "1"
        ? []
        : (
            await Promise.all(
              PACK_ENTRY_APPS.map((app) =>
                readZotLitPackEntries(join(workspaceRoot, app), mode),
              ),
            )
          ).flat();
    return resourcePackContents({
      pins,
      zotlit: zotlit.map(({ name, bytes, sha256, version }) => ({
        name,
        bytes,
        sha256,
        upstreamVersion: version,
      })),
      pdfOutline: join(modules, "pdf-outline"),
      pdfReader: join(modules, "pdf-reader"),
      pdfjs: join(modules, "pdfjs"),
      searchTokenizer,
      tree,
    });
  },
});
