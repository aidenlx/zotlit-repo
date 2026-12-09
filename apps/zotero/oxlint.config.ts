import { defineConfig } from "oxlint";

import {
  baseImports,
  nodeGlobalNames,
  nonEffectConfig,
} from "@zotlit/config/oxlint";

const companionNodeFix =
  "The Companion runs in Zotero, where Node is absent. Take the value from the Zotero API or a parameter.";

const companionNodeGlobals = {
  globals: nodeGlobalNames.map((name) => ({
    name,
    message: companionNodeFix,
  })),
  checkGlobalObject: true,
};

const zoteroPrefs = {
  object: "Zotero",
  property: "Prefs",
  message:
    "Use the typed `prefs` wrapper in src/prefs/index.ts, which passes the required global:true flag. Raw Zotero.Prefs targets the wrong extensions.zotero.* branch.",
};

const zoteroDebug = {
  object: "Zotero",
  property: "debug",
  message:
    'Log through getLogger from @logtape/logtape with a category under ["zotlit", "zotero", ...] (apps/zotero/CODING_STANDARDS.md). The sink in src/lib/logger.ts writes the records to Zotero.debug.',
};

const zoteroHttp = {
  object: "Zotero",
  property: "HTTP",
  message:
    "Use fetch. Zotero.HTTP.request is only for a CORS bypass that chrome-scope fetch cannot do: disable this rule on that line and give the reason (apps/zotero/policies/http.md).",
};

const monkeyAround = {
  name: "monkey-around",
  message:
    "The reader lives in the content compartment, and around() reparents prototypes across compartments, which trips Gecko's security membrane. Patch a reader method by plain assignment and restore it on dispose (apps/zotero/policies/reader-patching.md).",
};

export default defineConfig({
  extends: [nonEffectConfig],
  rules: {
    "zotlit-runtime/no-node-builtin": ["error", { message: companionNodeFix }],
    "no-restricted-properties": ["error", zoteroPrefs, zoteroDebug, zoteroHttp],
    "no-restricted-imports": [
      "error",
      { ...baseImports, paths: [...baseImports.paths, monkeyAround] },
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
        "no-restricted-properties": ["error", zoteroDebug, zoteroHttp],
      },
    },
    {
      // The log sink writes to Zotero.debug, and bootstrap reports a load failure before the sink exists.
      files: ["src/lib/logger.ts", "src/bootstrap.ts"],
      rules: {
        "no-restricted-properties": ["error", zoteroPrefs, zoteroHttp],
      },
    },
  ],
});
