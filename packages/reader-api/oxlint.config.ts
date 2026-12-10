import { defineConfig } from "oxlint";

import { baseImports, nonEffectConfig } from "@zotlit/config/oxlint";
import { secretAtSource } from "@zotlit/config/oxlint-secrets";
import { restrictImports } from "@zotlit/config/restrict-imports";

const contractOnly =
  "The reader contract crosses between two plugins: it takes Obsidian types only, so no Effect, Node, Zotero or ZotLit value reaches the other side.";

const contractRestrictions = [
  { group: ["*", "!obsidian", "!./*.ts"], message: contractOnly },
  { name: "obsidian", allowTypeImports: true, message: contractOnly },
];
const contractImports = restrictImports(baseImports, {
  add: contractRestrictions,
});

export default defineConfig({
  extends: [nonEffectConfig],
  rules: {
    "no-restricted-imports": ["error", contractImports],
  },
  overrides: [
    secretAtSource,
    {
      // Tests and configs do not cross to the other plugin.
      files: ["src/**/*.test.ts", "*.config.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(contractImports, { allow: contractRestrictions }),
        ],
      },
    },
  ],
});
