import { defineConfig } from "oxlint";

import {
  baseImports,
  jsPlugin,
  nodeGlobalNames,
  nonEffectConfig,
} from "@zotlit/config/oxlint";
import { secretAtSource } from "@zotlit/config/oxlint-secrets";
import { restrictImports } from "@zotlit/config/restrict-imports";

const companionNodeFix =
  "The Companion runs in Zotero, where Node is absent. Take the value from the Zotero API or a parameter.";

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
    'Log through getLogger from @logtape/logtape with a category under ["zotlit", "zotero", ...]. The sink in src/lib/logger.ts writes the records to Zotero.debug.',
};

const companionGlobals = {
  globals: [
    ...nodeGlobalNames.map((name) => ({ name, message: companionNodeFix })),
    { name: "console", message: zoteroDebug.message },
  ],
  checkGlobalObject: true,
};

const zoteroHttp = {
  object: "Zotero",
  property: "HTTP",
  message:
    "Use fetch. Zotero.HTTP.request is only for a CORS bypass that chrome-scope fetch cannot do: disable this rule on that line and give the reason.",
};

const monkeyAround = {
  name: "monkey-around",
  message:
    "The reader lives in the content compartment, and around() reparents prototypes across compartments, which trips Gecko's security membrane. Patch a reader method by plain assignment and restore it on dispose (apps/zotero/docs/reader-patching.md).",
};

const logtapeConfigure = {
  name: "@logtape/logtape",
  importNames: [
    "configure",
    "configureSync",
    "dispose",
    "disposeSync",
    "reset",
    "resetSync",
  ],
  message:
    'Log through getLogger(["zotlit", "zotero", ...]). Only setupLogging() in src/lib/logger.ts configures the LogTape sinks.',
};

const companionImports = restrictImports(baseImports, {
  add: [monkeyAround, logtapeConfigure],
});

export default defineConfig({
  extends: [nonEffectConfig],
  jsPlugins: [jsPlugin("oxlint-plugin-zotero.ts")],
  rules: {
    "zotlit-zotero/l10n-args-string": "error",
    "zotlit-zotero/logger-category": "error",
    "zotlit-runtime/no-node-builtin": ["error", { message: companionNodeFix }],
    "no-restricted-properties": ["error", zoteroPrefs, zoteroDebug, zoteroHttp],
    "no-restricted-imports": ["error", companionImports],
  },
  overrides: [
    { ...secretAtSource, files: ["{src,scripts}/**/*.{ts,tsx}"] },
    {
      // Zotero's Firefox 140 ESR ships no Temporal.
      files: ["src/**"],
      rules: {
        "effecttsgo/global-date": "off",
        "effecttsgo/global-date-in-effect": "off",
        "no-restricted-globals": ["error", companionGlobals],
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
      // The one patch of Zotero.HTTP.request: Zotero's WebDAV upload has no other hook. Zotero.HTTP is a chrome object, so around() crosses no content compartment.
      files: ["src/storage/direct-upload.ts"],
      rules: {
        "no-restricted-properties": ["error", zoteroPrefs, zoteroDebug],
        "no-restricted-imports": [
          "error",
          restrictImports(companionImports, { allow: [monkeyAround] }),
        ],
      },
    },
    {
      // setupLogging() configures the sinks.
      files: ["src/lib/logger.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(companionImports, { allow: [logtapeConfigure] }),
        ],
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
