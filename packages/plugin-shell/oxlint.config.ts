import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  pluginTestImports,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    ...pluginCodeOverrides({
      testImports: pluginTestImports,
      services: ["src/**"],
    }),
    {
      // Background work in no window, which lives as long as the plugin.
      files: ["src/obsidian/lifecycle.ts"],
      rules: { "zotlit-obsidian/no-global-timer": "off" },
    },
  ],
});
