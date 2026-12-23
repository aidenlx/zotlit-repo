import type { OxlintOverride } from "oxlint";
import { defineConfig } from "oxlint";

import baseConfig, { jsonWireText, promiseBridge } from "@zotlit/config/oxlint";
import {
  effectSchedulerPath,
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";
import type { RestrictedImports } from "@zotlit/config/restrict-imports";

import { VANILLA_DOM } from "./lint/oxlint-plugin.ts";

const readerModules = {
  group: [
    "@zotlit/pdf-reader",
    "@zotlit/pdf-reader/**",
    "@zotlit/pdfjs",
    "@zotlit/pdfjs/**",
    "!@zotlit/pdfjs/provenance.json",
  ],
  allowTypeImports: true,
  message:
    "ZotLit Reader owns the PDF reader and pdf.js; reach them through ReaderConnection and @zotlit/reader-api.",
};
const featureImports = restrictImports(runtimeImports, {
  add: [readerModules],
});

const preactModules = {
  group: [
    "react",
    "react/**",
    "react-dom",
    "react-dom/**",
    "preact",
    "preact/**",
    "@preact/**",
    "@effect/atom-react",
    "@effect/atom-react/**",
  ],
  allowTypeImports: true,
  message: VANILLA_DOM,
};
// A .tsx module holds components. colorDot (a cva class builder) and the row builders of the Mark Popup are plain functions in one.
const componentModules = {
  group: ["**/*.tsx"],
  allowTypeImports: true,
  allowImportNames: ["colorDot", "createPopupRow", "markPopupRow"],
  message: VANILLA_DOM,
};

const NOT_TESTS = [
  "src/**/*.test.ts",
  "src/**/*.browser-test.ts",
  "src/**/__fixtures__/**",
];

const yieldGuards = {
  ...effectSchedulerPath,
  allowImportNames: ["PreventSchedulerYield", "MaxOpsBeforeYield"],
};

function indexedDbYield(
  file: string,
  imports: RestrictedImports,
): OxlintOverride {
  return {
    files: [file],
    rules: {
      "no-restricted-imports": [
        "error",
        restrictImports(imports, {
          allow: [effectSchedulerPath],
          add: [yieldGuards],
        }),
      ],
    },
  };
}

const SERVICES = [
  "src/*/annotation-repository/**",
  "src/*/attachment-open/**",
  "src/*/excerpt-image/**",
  "src/*/pdf-annotation-editor/**",
  "src/*/reader-connection/**",
  "src/*/reader-session/**",
];

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: [...pluginCodeJsPlugins, "./lint/oxlint-plugin.ts"],
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    // the cache and pending-request keys and the write scope id are JSON arrays of strings and numbers, and a stored position was parsed from JSON: they cannot fail to encode
    jsonWireText([
      "src/desktop/excerpt-image/layer.ts",
      "src/obsidian/annotation-repository/core/writes.ts",
      "src/obsidian/annotation-repository/online/units.ts",
      "src/obsidian/excerpt-image/renderer.ts",
    ]),
    // canvas.toBlob reports through a callback inside Effect.tryPromise; Effect.callback would change the error type.
    promiseBridge([
      "src/core/excerpt-image/encode.ts",
      "src/obsidian/excerpt-image/cli-image.ts",
    ]),
    // The view registry commands settle Promises that the Preact view awaits.
    promiseBridge(["src/obsidian/annot-view/layout.tsx"]),
    {
      // The Promise-based queue under test is driven with Promise.all.
      files: ["src/core/excerpt-image/pdf-queue.test.ts"],
      rules: { "effecttsgo/promise-all-in-effect": "off" },
    },
    {
      files: ["src/**"],
      excludeFiles: NOT_TESTS,
      rules: { "no-restricted-imports": ["error", featureImports] },
    },
    ...pluginCodeOverrides({
      testAllow: [readerModules],
      services: SERVICES,
      imports: featureImports,
    }),
    {
      files: ["src/*/annot-view/**"],
      rules: { "zotlit-obsidian/no-global-timer": "error" },
    },
    {
      files: ["src/*/annot-view/*.{ts,tsx}"],
      excludeFiles: ["**/*.test.{ts,tsx}"],
      rules: { "zotlit-design/annotation-view": "error" },
    },
    // IndexedDB transactions must finish before a yield: allow the yield guards.
    indexedDbYield("src/obsidian/excerpt-image/store.ts", featureImports),
    indexedDbYield(
      "src/obsidian/excerpt-image/store.browser-test.ts",
      restrictImports(featureImports, { allow: [readerModules] }),
    ),
    {
      // The Mark Popup (mark-popup*, its host and create-popup.tsx) is the one Preact root of the reader; creation.ts and selection.ts make its create and selected variants.
      files: ["src/*/pdf-annotation-editor/**"],
      excludeFiles: [
        ...NOT_TESTS,
        "src/obsidian/pdf-annotation-editor/mark-popup*",
        "src/obsidian/pdf-annotation-editor/create-popup.tsx",
        "src/obsidian/pdf-annotation-editor/creation.ts",
        "src/obsidian/pdf-annotation-editor/selection.ts",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          // Last, so that the entries before it keep these restrictions; the IndexedDB yield guards are for excerpt-image/store.ts only.
          restrictImports(featureImports, {
            add: [preactModules, componentModules],
            allow: [yieldGuards],
          }),
        ],
        "zotlit-annotations/vanilla-dom": "error",
      },
    },
  ],
});
