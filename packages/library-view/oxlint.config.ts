import { defineConfig } from "oxlint";

import baseConfig, { jsonWireText } from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  pluginTestImports,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";

const SERVICES = ["src/*/release/**"];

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
    ...pluginCodeOverrides({
      testImports: pluginTestImports,
      services: SERVICES,
    }),
  ],
});
