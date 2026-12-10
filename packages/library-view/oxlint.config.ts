import { defineConfig } from "oxlint";

import baseConfig, { jsonWireText } from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  pluginTestImports,
  runtimeImports,
  withPatterns,
} from "@zotlit/config/oxlint-plugin-code";

const SERVICES = ["src/*/release/**"];

const zoteroWrites = {
  group: [
    "@zotlit/plugin-services/core/zotero-local-api/**",
    "@zotlit/plugin-services/obsidian/zotero-local-api/**",
    "@zotlit/annotations/obsidian/annotation-repository/**",
  ],
  message:
    "The Library View reads Zotero only through ZoteroReads, the database Read Mode, and saves its document to plugin data, so browsing the library never changes Zotero.",
};
const featureImports = withPatterns(runtimeImports, [zoteroWrites]);

const NOT_TESTS = [
  "src/**/*.test.ts",
  "src/**/*.test.tsx",
  "src/**/__fixtures__/**",
];

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    // the item filters embed an Indexed Key list as a JSON array of strings
    jsonWireText([
      "src/desktop/library/atoms.ts",
      "src/desktop/library/card-model.ts",
    ]),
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
  ],
});
