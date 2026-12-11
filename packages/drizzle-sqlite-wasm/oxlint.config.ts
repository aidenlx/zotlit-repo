import { defineConfig } from "oxlint";

import { nonEffectConfig, promiseBridge } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [nonEffectConfig],
  overrides: [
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
