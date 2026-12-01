import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  overrides: [
    {
      // prepareQuery overrides the method of drizzle's SQLiteAsyncSession.
      files: ["src/session.ts"],
      rules: { "max-params": "off" },
    },
    {
      // jitMappers tests with new Function whether the host allows generated code.
      files: ["src/sqlite-wasm.ts"],
      rules: { "typescript/no-implied-eval": "off" },
    },
  ],
});
