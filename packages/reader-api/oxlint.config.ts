import { defineConfig } from "oxlint";

import {
  fileSystemAdapterPath,
  nonEffectConfig,
  parentImportPattern,
} from "@zotlit/config/oxlint";
import { secretAtSource } from "@zotlit/config/oxlint-secrets";

const contractOnly =
  "The reader contract crosses between two plugins: it takes Obsidian types only, so no Effect, Node, Zotero or ZotLit value reaches the other side.";

export default defineConfig({
  extends: [nonEffectConfig],
  rules: {
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          parentImportPattern,
          { group: ["*", "!obsidian", "!./*.ts"], message: contractOnly },
        ],
        paths: [
          { name: "obsidian", allowTypeImports: true, message: contractOnly },
          fileSystemAdapterPath,
        ],
      },
    ],
  },
  overrides: [
    secretAtSource,
    {
      // Tests and configs do not cross to the other plugin.
      files: ["src/**/*.test.ts", "*.config.ts"],
      rules: {
        "no-restricted-imports": ["error", { patterns: [parentImportPattern] }],
      },
    },
  ],
});
