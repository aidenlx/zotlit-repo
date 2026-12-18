import { defineConfig } from "oxlint";

import baseConfig, {
  baseImports,
  packageRuntimeFiles,
  dateGlobals,
  jsonWireText,
  jsPlugin,
  itemQuerySchemaPaths,
} from "@zotlit/config/oxlint";
import { restrictImports } from "@zotlit/config/restrict-imports";

const staticVocabulary = {
  group: [
    "./schema",
    "./schema.*",
    "./describe-attachment-query",
    "./describe-attachment-query.*",
    "./describe-annotation-query",
    "./describe-annotation-query.*",
    "./describe-item-query",
    "./describe-item-query.*",
    "#schema*",
    "#describe-*-query*",
  ],
  allowTypeImports: true,
  message: "The static Item Query Schema and vocabulary are build-only.",
};
const errorValueImports = {
  group: ["*"],
  allowTypeImports: true,
  message:
    "src/filter-error.ts holds the Error Value sentences that the value modules and src/diagnose.ts import. Import only types here, so the module stays free of the value modules; write a value that a sentence needs in this file.",
};
const sqlMessage =
  "@zotlit/db owns every SQL statement of ZotLit Query. Add a reader to @zotlit/db/item-query and call it here.";
const sqlAccess = {
  group: [
    "drizzle-orm",
    "drizzle-orm/**",
    "@sqlite.org/**",
    "node:sqlite",
    "better-sqlite3",
    "@zotlit/drizzle-sqlite-wasm",
    "@zotlit/drizzle-sqlite-wasm/**",
    "@zotlit/db/client/**",
  ],
  message: sqlMessage,
};
const zoteroDatabase = {
  name: "@zotlit/db",
  importNames: ["ZoteroDatabase"],
  message: sqlMessage,
};
const wallTime =
  "Count with ItemQueryStatementObserver and ItemQuerySliceObserver; a bound on wall time depends on the load of the machine.";
const clockModules = {
  group: [
    "node:perf_hooks",
    "perf_hooks",
    "node:process",
    "process",
    "node:os",
    "os",
    "node:timers",
    "node:timers/*",
    "timers",
    "timers/*",
    "effect/Clock",
    "effect/DateTime",
  ],
  message: wallTime,
};
const clockNames = {
  name: "effect",
  importNames: ["Clock", "DateTime"],
  message: wallTime,
};
const itemQueryImports = restrictImports(baseImports, {
  add: [staticVocabulary, sqlAccess, zoteroDatabase],
});
const buildImports = restrictImports(itemQueryImports, {
  allow: [staticVocabulary, ...itemQuerySchemaPaths],
});
const fixtureImports = restrictImports(itemQueryImports, {
  allow: [sqlAccess, zoteroDatabase],
});
const testImports = restrictImports(buildImports, {
  allow: [sqlAccess, zoteroDatabase],
});

export default defineConfig({
  extends: [baseConfig],
  jsPlugins: [jsPlugin("oxlint-plugin-item-query.ts")],
  rules: {
    "no-restricted-imports": ["error", itemQueryImports],
    "zotlit-item-query/no-rendered-cast": "error",
    "zotlit-item-query/no-dataset-branch": "error",
  },
  overrides: [
    {
      files: [
        "src/{diagnose,request,projection,projection-path,filter-plan,filter-error,match-condition,formulas}.ts",
      ],
      rules: { "zotlit-item-query/diagnostic-facts": "error" },
    },
    {
      files: packageRuntimeFiles("item-query", "src/filter-evaluate.ts"),
      rules: { "zotlit-item-query/reserve-allocation": "error" },
    },
    // diagnostics quote a key or argument as JSON text, and the text sweep keys its cache by a JSON array of strings and numbers
    jsonWireText(["src/request.ts", "src/text-sweep.ts"]),
    {
      // thrown and caught inside this file, never an Effect failure
      files: ["src/filter-plan.ts"],
      rules: { "effecttsgo/extends-native-error": "off" },
    },
    {
      // Static vocabulary generation owns these values.
      files: [
        "src/schema.ts",
        "src/describe-item-query.ts",
        "src/describe-annotation-query.ts",
        "src/describe-attachment-query.ts",
      ],
      rules: {
        "no-restricted-imports": ["error", buildImports],
      },
    },
    {
      // Tests, configs and scripts can import the build-only schema, and tests open the scenario database.
      files: [
        "src/**/*.{test,spec}.{ts,tsx,js,jsx}",
        "*.{config,setup}.{ts,js,mjs,cjs}",
        "scripts/**",
      ],
      rules: {
        "no-restricted-imports": ["error", testImports],
        "zotlit-item-query/no-dataset-branch": "off",
      },
    },
    {
      // Test fixtures hand the scenario database to runEffect.
      files: ["src/__fixtures__/**"],
      rules: {
        "no-restricted-imports": ["error", fixtureImports],
        "zotlit-item-query/no-dataset-branch": "off",
      },
    },
    {
      // the invariants count statements and pauses, so a run on a loaded machine gives the same result
      files: ["src/invariants.test.ts"],
      rules: {
        "no-restricted-globals": [
          "error",
          {
            ...dateGlobals,
            globals: [
              "Date",
              "performance",
              "process",
              "setTimeout",
              "setInterval",
              "setImmediate",
            ].map((name) => ({ name, message: wallTime })),
          },
        ],
        "no-restricted-properties": [
          "error",
          ...[
            ["Temporal", "Now"],
            ["globalThis", "Temporal"],
            ["self", "Temporal"],
            ["window", "Temporal"],
            ["vi", "getRealSystemTime"],
            ["Effect", "clockWith"],
            ["Effect", "timed"],
            ["Effect", "sleep"],
            ["Effect", "delay"],
            ["Effect", "timeout"],
            ["Effect", "timeoutOption"],
            ["Effect", "timeoutOrElse"],
          ].map(([object, property]) => ({
            object,
            property,
            message: wallTime,
          })),
        ],
        "no-restricted-imports": [
          "error",
          restrictImports(testImports, { add: [clockModules, clockNames] }),
        ],
      },
    },
    {
      files: ["src/filter-error.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(itemQueryImports, {
            add: [errorValueImports],
            allow: [clockModules, clockNames],
          }),
        ],
      },
    },
  ],
});
