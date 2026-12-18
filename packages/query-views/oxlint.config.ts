import { defineConfig } from "oxlint";

import baseConfig, {
  fileSystemAdapterPath,
  jsonWireText,
  jsPlugin,
  promiseBridge,
} from "@zotlit/config/oxlint";
import {
  effectIndexPath,
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";

const SERVICES = ["src/*/item-query/**"];

const zoteroLocalApi = {
  group: ["**/zotero-local-api/**", "**/annotation-repository/**"],
  message:
    "The Annotation Suggester searches the database only, so it works with Zotero closed (ADR 0069). Search through searchAnnotations in src/desktop/annotation-suggest/annotation-search.ts, which runs a Query View on the Item Index.",
};

const jobImports = restrictImports(runtimeImports, {
  allow: [effectIndexPath, zoteroLocalApi],
  add: [
    {
      ...effectIndexPath,
      importNames: effectIndexPath.importNames?.filter(
        (name) => name !== "Scheduler",
      ),
    },
  ],
});

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: [...pluginCodeJsPlugins, jsPlugin("oxlint-plugin-item-query.ts")],
  rules: {
    ...pluginCodeRules(runtimeImports),
    "zotlit-item-query/no-rendered-cast": "error",
    "zotlit-item-query/no-dataset-branch": "error",
  },
  overrides: [
    {
      files: [
        "src/{worker,obsidian}/item-query/{answer,contract,advice,decode,recovery,render,search-warnings,service,delivery}.ts",
      ],
      rules: { "zotlit-item-query/diagnostic-facts": "error" },
    },
    // the Query View answer encodes each row with JSON.stringify, about twice as fast per row as a Schema encode (200k rows: 65 ms against 125 ms), and the page filter embeds a JSON array of Indexed Keys
    jsonWireText([
      "src/worker/item-query/answer.ts",
      "src/obsidian/query-view/atoms.ts",
    ]),
    // The draw latch hands a Promise to the DOM paint check.
    promiseBridge(["src/core/query-view/draw-latch.ts"]),
    ...pluginCodeOverrides({
      services: SERVICES,
    }),
    {
      files: ["src/*/annot-view/*.{ts,tsx}"],
      excludeFiles: ["**/*.test.{ts,tsx}"],
      rules: { "zotlit-design/annotation-view": "error" },
    },
    {
      files: ["src/obsidian/query-view/obsidian-private/**"],
      rules: { "zotlit-private/no-unknown-cast": "error" },
    },
    {
      // A test's fake App stands in for the whole surface.
      files: ["src/obsidian/query-view/obsidian-private/*.test.ts"],
      rules: { "zotlit-private/no-unknown-cast": "off" },
    },
    {
      // A test names the dataset it runs.
      files: ["src/**/*.test.{ts,tsx}"],
      rules: { "zotlit-item-query/no-dataset-branch": "off" },
    },
    {
      files: [
        "src/core/annotation-suggest/**",
        "src/obsidian/annotation-suggest/**",
      ],
      excludeFiles: ["**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(runtimeImports, { add: [zoteroLocalApi] }),
        ],
      },
    },
    {
      files: ["src/desktop/annotation-suggest/**"],
      excludeFiles: ["**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(runtimeImports, {
            allow: [fileSystemAdapterPath],
            add: [zoteroLocalApi],
          }),
        ],
      },
    },
    {
      // The query job installs its own Scheduler.
      files: ["src/worker/item-query/job.ts"],
      rules: { "no-restricted-imports": ["error", jobImports] },
    },
    {
      // Measures main-thread gaps with a real timer on purpose, outside any window.
      files: ["src/desktop/item-query/measure.ts"],
      rules: {
        "zotlit-obsidian/no-global-timer": "off",
        "zotlit-services/timer-in-effect": "off",
      },
    },
  ],
});
