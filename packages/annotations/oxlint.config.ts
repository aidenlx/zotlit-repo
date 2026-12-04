import type { OxlintOverride } from "oxlint";
import { defineConfig } from "oxlint";

import baseConfig, { jsonWireText, promiseBridge } from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  pluginTestImports,
  runtimeImports,
  withPatterns,
} from "@zotlit/config/oxlint-plugin-code";
import type { RestrictedImports } from "@zotlit/config/oxlint-plugin-code";

const readerModules = {
  group: [
    "@zotlit/pdf-reader",
    "@zotlit/pdf-reader/**",
    "@zotlit/pdfjs",
    "@zotlit/pdfjs/**",
  ],
  allowTypeImports: true,
  message:
    "ZotLit Reader owns the PDF reader and pdf.js; reach them through ReaderConnection and @zotlit/reader-api.",
};
const featureImports = withPatterns(runtimeImports, [readerModules]);

const NOT_TESTS = [
  "src/**/*.test.ts",
  "src/**/*.browser-test.ts",
  "src/**/__fixtures__/**",
];

function indexedDbYield(
  file: string,
  imports: RestrictedImports,
): OxlintOverride {
  return {
    files: [file],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          ...imports,
          paths: imports.paths.map((path) =>
            path.name === "effect/Scheduler"
              ? {
                  ...path,
                  allowImportNames: [
                    "PreventSchedulerYield",
                    "MaxOpsBeforeYield",
                  ],
                }
              : path,
          ),
        },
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
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    // the cache and pending-request keys and the write scope id are JSON arrays of strings and numbers, which cannot fail to encode
    jsonWireText([
      "src/desktop/excerpt-image/layer.ts",
      "src/obsidian/annotation-repository/core/writes.ts",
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
      testImports: pluginTestImports,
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
      runtimeImports,
    ),
  ],
});
