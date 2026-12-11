import { defineConfig } from "oxlint";

import { nonEffectConfig, nodeAllowed } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [nonEffectConfig],
  overrides: [
    nodeAllowed(["**/*"]),
    {
      // The VFS methods take the parameters of the sqlite3_vfs and sqlite3_io_methods C signatures.
      files: ["src/page-store.ts"],
      rules: { "max-params": "off" },
    },
  ],
});
