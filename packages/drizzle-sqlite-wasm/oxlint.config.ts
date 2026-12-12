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
    "@zotlit/drizzle-sqlite-wasm is a generic driver: it knows no Zotero, ZotLit or Obsidian module, and a caller gives its own relations (as @zotlit/db/client/wasm does). Put the app code in the caller.",
};

const driverImports = restrictImports(baseImports, { add: [hostFree] });

export default defineConfig({
  extends: [nonEffectConfig],
  rules: { "no-restricted-imports": ["error", driverImports] },
  overrides: [
    {
      // The workerd fixture runs the driver conformance suite of @zotlit/db-testing, as the tests do.
      files: ["src/__fixtures__/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(driverImports, { allow: [hostFree] }),
        ],
      },
    },
    // sqlite3InitModule is a Promise-based Emscripten loader.
    promiseBridge(["src/sqlite-wasm.ts"]),
    {
      // prepareQuery overrides the method of drizzle's SQLiteAsyncSession.
      files: ["src/session.ts"],
      rules: { "max-params": "off" },
    },
    {
      // SqliteWasmTransaction.transaction repeats drizzle's `T extends Promise<any>` conditional, which an override must match exactly.
      files: ["src/session.ts"],
      rules: { "typescript/no-explicit-any": "off" },
    },
    {
      // The memory VFS methods take the parameters of the sqlite3_vfs and sqlite3_io_methods C signatures.
      files: ["src/__fixtures__/memory-vfs.ts"],
      rules: { "max-params": "off" },
    },
    {
      // jitMappers tests with new Function whether the host allows generated code.
      files: ["src/sqlite-wasm.ts"],
      rules: { "typescript/no-implied-eval": "off" },
    },
  ],
});
