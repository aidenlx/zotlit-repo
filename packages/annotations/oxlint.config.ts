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

const componentModules = {
  group: ["**/*.tsx"],
  allowTypeImports: true,
  message: VANILLA_DOM,
};

// The files that add or change DOM inside the element of a PDF.js page (`page.div`, `view.div` or another name), `surface.ts`, which measures that DOM, and the modules that only they import and that make what they draw there.
const PAGE_LAYERS = [
  "src/obsidian/pdf-annotation-editor/{render,surface,binding,text-draft}.{ts,tsx}",
  "src/core/pdf-annotation-editor/rect-union-outline.{ts,tsx}",
];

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
    // the cache and pending-request keys are JSON arrays of strings and numbers, and a stored position was parsed from JSON: they cannot fail to encode
    jsonWireText([
      "src/desktop/excerpt-image/layer.ts",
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
      files: PAGE_LAYERS,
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
