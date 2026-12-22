import { defineConfig } from "oxlint";

import {
  baseImports,
  nonEffectConfig,
  promiseBridge,
} from "@zotlit/config/oxlint";
import { restrictImports } from "@zotlit/config/restrict-imports";

const hostFree = {
  group: [
    "@zotlit/*",
    "@zotlit/*/**",
    "*zotero*",
    "*zotero*/**",
    "*obsidian*",
    "*obsidian*/**",
  ],
  message:
    "@zotlit/sqlite is a generic driver: it knows no Zotero, ZotLit or Obsidian module, so put the app code in the caller.",
};

const driverImports = restrictImports(baseImports, { add: [hostFree] });

export default defineConfig({
  extends: [nonEffectConfig],
  rules: { "no-restricted-imports": ["error", driverImports] },
  overrides: [
    // sqlite3InitModule is a Promise-based Emscripten loader.
    promiseBridge(["src/sqlite-wasm.ts"]),
    {
      // The memory VFS methods take the parameters of the sqlite3_vfs and sqlite3_io_methods C signatures.
      files: ["src/__fixtures__/memory-vfs.ts"],
      rules: { "max-params": "off" },
    },
  ],
});
