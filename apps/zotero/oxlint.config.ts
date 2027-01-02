import { defineConfig } from "oxlint";

import baseConfig, {
  baseImports,
  jsPlugin,
  nodeGlobalNames,
} from "@zotlit/config/oxlint";
import {
  effectPluginJsPlugins,
  effectPluginOverrides,
  effectPluginRules,
} from "@zotlit/config/oxlint-effect-code";
import { companionSettings } from "@zotlit/config/oxlint-package-writing";
import { kitRules, shadcnLintPlugin } from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";

const companionNodeFix =
  "The Companion runs in Zotero, where Node is absent. Take the value from the Zotero API or a parameter.";

const zoteroPrefs = {
  object: "Zotero",
  property: "Prefs",
  message:
    "Use CompanionPrefs of src/prefs/index.ts, which passes the required global:true flag. Raw Zotero.Prefs targets the wrong extensions.zotero.* branch.",
};

const zoteroDebug = {
  object: "Zotero",
  property: "debug",
  message:
    'Log through Effect.log* or, in plain code, getLogger(["zotlit", "zotero", ...]) from src/kit/log.ts. Its sink writes the records to Zotero.debug.',
};

const companionGlobals = {
  globals: [
    ...nodeGlobalNames.map((name) => ({ name, message: companionNodeFix })),
    { name: "console", message: zoteroDebug.message },
  ],
  checkGlobalObject: true,
};

const kitServices = {
  Zotero:
    "the service of src/kit that wraps the API, such as ZoteroPrefs, Library, MainWindows or Launcher",
  Services: "ZoteroWindows, Dialogs or CredentialStore of src/kit",
  ChromeUtils: "a service of src/kit",
  Components: "Launcher, Clipboard or CredentialStore of src/kit",
  Cc: "Launcher of src/kit",
  Ci: "Launcher of src/kit",
  Cu: "a service of src/kit",
  PathUtils: "ZoteroFiles of src/kit",
  IOUtils: "ZoteroFiles of src/kit",
};

const featureGlobals = {
  ...companionGlobals,
  globals: [
    ...companionGlobals.globals,
    ...Object.entries(kitServices).map(([name, service]) => ({
      name,
      message: `Use ${service}. When none covers the API, add a service in src/kit.`,
    })),
  ],
};

const zoteroHttp = {
  object: "Zotero",
  property: "HTTP",
  message:
    "Use fetch. To change a request that Zotero itself sends, intercept it through ZoteroHttpPatch of src/kit/http-patch.ts.",
};

const monkeyAround = {
  name: "monkey-around",
  message:
    "The reader lives in the content compartment, and around() reparents prototypes across compartments, which trips Gecko's security membrane. Patch a reader method by plain assignment and restore it on dispose (apps/zotero/docs/reader-patching.md).",
};

const managedRuntimePaths = [
  { name: "effect", importNames: ["ManagedRuntime"] },
  { name: "effect/ManagedRuntime" },
].map((path) => ({
  ...path,
  allowTypeImports: true,
  message:
    "The Companion has one ManagedRuntime, in src/main.ts. Build the service as a Layer of that runtime, and run an Effect from a Zotero callback with FiberSet.makeRuntime or Effect.runSyncWith in the layer.",
}));

const companionImports = restrictImports(baseImports, {
  add: [monkeyAround, ...managedRuntimePaths],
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
].map((property) => ({ property, message: chromeMessage }));

const parsedMarkup = ["insertAdjacentHTML", "innerHTML", "outerHTML"].map(
  (property) => ({
    property,
    message:
      "Text that Zotero parses as markup can carry elements and links of an item title or a server answer into a privileged window. Draw the settings pane with JSX, and set textContent elsewhere.",
  }),
);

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
  ...parsedMarkup,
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
  extends: [baseConfig],
  settings: {
    ...companionSettings,
    shadcn: {
      note: "The rules are in apps/zotero/DESIGN.md; the components are in apps/zotero/registry.json.",
    },
  },
  jsPlugins: [
    ...effectPluginJsPlugins,
    jsPlugin("oxlint-plugin-obsidian-css.ts"),
    jsPlugin("oxlint-plugin-zotero.ts"),
    shadcnLintPlugin,
  ],
  rules: {
    ...effectPluginRules,
    ...kitRules([]),
    "react/no-danger": "error",
    "zotlit-css/class-in-cn": "error",
    "zotlit-css/style-property": "error",
    "zotlit-zotero/l10n-args-string": "error",
    "zotlit-zotero/pref-global-flag": "error",
    "zotlit-runtime/no-node-builtin": ["error", { message: companionNodeFix }],
    "no-restricted-properties": restrictedProperties(),
    "no-restricted-imports": ["error", companionImports],
  },
  overrides: [
    ...effectPluginOverrides({ services: ["src/**"] }),
    {
      // The scripts are Node programs that print to the terminal.
      files: ["scripts/**"],
      rules: { "effecttsgo/global-console": "off" },
    },
    {
      // getLogger stamps the records of plain code, which has no Effect Clock.
      files: ["src/kit/log.ts"],
      rules: { "zotlit-services/clock-time": "off" },
    },
    {
      // The one runtime of the Companion.
      files: ["src/main.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(companionImports, { allow: managedRuntimePaths }),
        ],
      },
    },
    {
      // Zotero's Firefox 140 ESR ships no Temporal. A Zotero global stays behind a service of src/kit.
      files: ["src/**"],
      rules: {
        "effecttsgo/global-date": "off",
        "effecttsgo/global-date-in-effect": "off",
        "no-restricted-globals": ["error", featureGlobals],
        "typescript/no-restricted-types": "off",
      },
    },
    {
      // The Zotero kit wraps the Zotero globals, and bootstrap.ts loads main.js with them before the kit exists.
      files: ["src/kit/**", "src/bootstrap.ts"],
      rules: { "no-restricted-globals": ["error", companionGlobals] },
    },
    {
      // Tests run in Node, not in Zotero.
      files: ["src/**/*.test.ts"],
      rules: { "no-restricted-globals": "off" },
    },
    {
      // A build script with no Effect program: it decodes the manifest and throws on bad input.
      files: ["scripts/manifest.ts"],
      rules: { "effecttsgo/schema-sync": "off" },
    },
    {
      // A build script with no Effect program: Vite reports the error that it throws.
      files: ["scripts/inlang-fluent.ts"],
      rules: { "effecttsgo/extends-native-error": "off" },
    },
    {
      // The one wrapper of Zotero.Prefs: ZoteroPrefs takes the global flag as a parameter.
      files: ["src/kit/prefs.ts"],
      rules: { "no-restricted-properties": restrictedProperties(zoteroPrefs) },
    },
    {
      // The one patch of Zotero.HTTP.request: Zotero's WebDAV upload has no other hook. Zotero.HTTP is a chrome object, so around() crosses no content compartment.
      files: ["src/kit/http-patch.ts"],
      rules: {
        "no-restricted-properties": restrictedProperties(zoteroHttp),
        "no-restricted-imports": [
          "error",
          restrictImports(companionImports, { allow: [monkeyAround] }),
        ],
      },
    },
    {
      // The one patch of Zotero.Sync.Storage.Request, and only in Zotero 9 and 10, where two downloads of one file at a time can give wrong bytes. The class is a chrome object, so around() crosses no content compartment.
      files: ["src/kit/stored-files.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(companionImports, { allow: [monkeyAround] }),
        ],
      },
    },
    {
      files: ["src/prefs/ui/**"],
      rules: {
        "shadcn/no-restyle": "off",
        "shadcn/require-static-classes": "off",
        "zotlit-css/native-control-layout": "off",
      },
    },
    {
      // The log sink writes to Zotero.debug, and bootstrap reports a load failure before the sink exists.
      files: ["src/kit/log.ts", "src/bootstrap.ts"],
      rules: { "no-restricted-properties": restrictedProperties(zoteroDebug) },
    },
    {
      // Zotero has no registry for a standalone item-pane sidenav button, so the Database Status control builds its own nodes.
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
      files: ["src/kit/menus.ts"],
      rules: {
        "no-restricted-properties": restrictedProperties(collectionTreeRow),
      },
    },
  ],
});
