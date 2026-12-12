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

const chromeMessage =
  "Add UI through a Zotero registry: MenuManager, ItemTreeManager, ItemPaneManager, Reader.registerEventListener or PreferencePanes. Build nodes by hand only for a surface that no registry covers: allow that module in oxlint.config.ts with the reason, and remove its nodes from each open window on disposal (policies/chrome-injection.md).";

const handBuiltChrome = [
  "createXULElement",
  "createElement",
  "createElementNS",
  "parseXULToFragment",
  "cloneNode",
  "importNode",
  "insertAdjacentHTML",
  "innerHTML",
  "outerHTML",
].map((property) => ({ property, message: chromeMessage }));

const collectionTreeRow = {
  property: "collectionTreeRow",
  message:
    "Zotero 10 removed collectionTreeRow, and its getter throws. Read the row through contextScope() in src/menus/collection-scope.ts, which tests for the Zotero 10 name collectionTreeRows first.",
};

interface RestrictedProperty {
  readonly object?: string;
  readonly property: string;
  readonly message: string;
}

const companionProperties: readonly RestrictedProperty[] = [
  zoteroPrefs,
  zoteroDebug,
  zoteroHttp,
  collectionTreeRow,
  ...handBuiltChrome,
];

/** The restricted properties of the Companion, less the entries that a file may use. */
function restrictedProperties(
  ...allowed: readonly RestrictedProperty[]
): ["error", ...RestrictedProperty[]] {
  return [
    "error",
    ...companionProperties.filter((entry) => !allowed.includes(entry)),
  ];
}

export default defineConfig({
  extends: [nonEffectConfig],
  jsPlugins: [jsPlugin("oxlint-plugin-zotero.ts")],
  rules: {
    "zotlit-zotero/l10n-args-string": "error",
    "zotlit-zotero/logger-category": "error",
    "zotlit-zotero/pref-global-flag": "error",
    "zotlit-runtime/no-node-builtin": ["error", { message: companionNodeFix }],
    "no-restricted-properties": restrictedProperties(),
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
      rules: { "no-restricted-properties": restrictedProperties(zoteroPrefs) },
    },
    {
      // The one patch of Zotero.HTTP.request: Zotero's WebDAV upload has no other hook. Zotero.HTTP is a chrome object, so around() crosses no content compartment.
      files: ["src/storage/direct-upload.ts"],
      rules: {
        "no-restricted-properties": restrictedProperties(zoteroHttp),
        "no-restricted-imports": [
          "error",
          restrictImports(companionImports, { allow: [monkeyAround] }),
        ],
      },
    },
    {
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
      rules: { "no-restricted-properties": restrictedProperties(zoteroDebug) },
    },
    {
      // Zotero has no registry for a standalone item-pane sidenav button, so the Database Status control builds its own nodes (ADR 0023).
      files: ["src/status/index.ts"],
      rules: {
        "no-restricted-properties": restrictedProperties(...handBuiltChrome),
      },
    },
    {
      // ItemTreeManager places the cell that renderCell builds.
      files: ["src/note-status/index.ts"],
      rules: {
        "no-restricted-properties": restrictedProperties(
          ...handBuiltChrome.filter(
            ({ property }) => property === "createElement",
          ),
        ),
      },
    },
    {
      // The one reader of the Zotero 9 name, after the Zotero 10 test.
      files: ["src/menus/collection-scope.ts"],
      rules: {
        "no-restricted-properties": restrictedProperties(collectionTreeRow),
      },
    },
  ],
});
