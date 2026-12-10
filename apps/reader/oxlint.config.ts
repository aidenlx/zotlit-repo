import { defineConfig } from "oxlint";

import { nonEffectConfig } from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  pluginTestImports,
  readerImports,
} from "@zotlit/config/oxlint-plugin-code";

export default defineConfig({
  extends: [nonEffectConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(readerImports),
  overrides: [
    ...pluginCodeOverrides({ testImports: pluginTestImports }),
    {
      files: ["vite.config.ts"],
      rules: {
        "zotlit-build/strict-execution-order": "error",
        "effecttsgo/global-console": "off",
        "effecttsgo/global-console-in-effect": "off",
      },
    },
  ],
});
