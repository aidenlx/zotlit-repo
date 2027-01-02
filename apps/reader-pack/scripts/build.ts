#!/usr/bin/env node
import { join, resolve } from "node:path";

import packageJson from "@zotlit/reader-pack/package.json" with { type: "json" };
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import type { PackDescription } from "@zotlit/scripts/shell/pack-build";
import { buildPack } from "@zotlit/scripts/shell/pack-build";
import {
  ZOTLIT_PACK_SCRIPTS_ENV,
  zotlitPackSources,
} from "@zotlit/scripts/shell/zotlit-pack-entries";

import { readerPackContents } from "./pack.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const workspaceRoot = await getWorkspaceRoot(packageRoot);
const modules = join(packageRoot, "node_modules", "@zotlit");

export const pack: PackDescription = {
  plugin: "reader-pack",
  packageRoot,
  packageJson,
  helpSourceLines: [
    "The PDF.js entries come from @zotlit/pdf-reader and must equal their pins in package.json (packEntries).",
    "production also packs the Language Packs that the production build of ZotLit Reader writes to",
    `dist/pack-entries/; development leaves them in the main.js of the Reader, or with ${ZOTLIT_PACK_SCRIPTS_ENV}=1 packs those of dist/pack-entries-dev/.`,
  ],
  contents: async (pins, mode) =>
    readerPackContents({
      pins,
      readerEntries: await zotlitPackSources(
        join(workspaceRoot, "apps/reader"),
        mode,
      ),
      pdfReader: join(modules, "pdf-reader"),
      pdfjs: join(modules, "pdfjs"),
    }),
};

if (import.meta.main) await buildPack(pack);
