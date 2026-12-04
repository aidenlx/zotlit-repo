import { defineConfig } from "oxlint";

import { nodeGlobalNames, nonEffectConfig } from "@zotlit/config/oxlint";

const companionNodeFix =
  "The Companion runs in Zotero, where Node is absent. Take the value from the Zotero API or a parameter.";

const companionNodeGlobals = {
  globals: nodeGlobalNames.map((name) => ({
    name,
    message: companionNodeFix,
  })),
  checkGlobalObject: true,
};

export default defineConfig({
  extends: [nonEffectConfig],
  rules: {
    "zotlit-runtime/no-node-builtin": ["error", { message: companionNodeFix }],
    "no-restricted-properties": [
      "error",
      {
        object: "Zotero",
        property: "Prefs",
        message:
          "Use the typed `prefs` wrapper in src/prefs/index.ts, which passes the required global:true flag. Raw Zotero.Prefs targets the wrong extensions.zotero.* branch.",
      },
    ],
  },
  overrides: [
    {
      // Zotero's Firefox 140 ESR ships no Temporal (policies/dates.md).
      files: ["src/**"],
      rules: {
        "effecttsgo/global-date": "off",
        "effecttsgo/global-date-in-effect": "off",
        "no-restricted-globals": ["error", companionNodeGlobals],
        "typescript/no-restricted-types": "off",
      },
    },
    {
      // Tests run in Node, not in Zotero.
      files: ["src/**/*.test.ts"],
      rules: { "no-restricted-globals": "off" },
    },
    {
      // The Companion holds no Effect program: these plain functions decode a response and the build manifest and throw on bad input.
      files: ["src/note-status/index.ts", "scripts/manifest.ts"],
      rules: { "effecttsgo/schema-sync": "off" },
    },
    {
      // The typed prefs wrapper itself calls Zotero.Prefs.
      files: ["src/prefs/index.ts"],
      rules: {
        "no-restricted-properties": "off",
      },
    },
  ],
});
