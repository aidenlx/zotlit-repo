import { defineConfig } from "oxlint";

import baseConfig, { jsonWireText } from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";

const SERVICES = ["src/*/release/**"];

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    jsonWireText([
      "src/obsidian/library/atoms.ts",
      "src/obsidian/library/card-model.ts",
    ]),
    ...pluginCodeOverrides({
      services: SERVICES,
    }),
  ],
});
