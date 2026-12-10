import { defineConfig } from "oxlint";

import baseConfig, { promiseBridge } from "@zotlit/config/oxlint";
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
    // The plugin unload hook races a window timer against a Promise.
    promiseBridge(["src/obsidian/lifecycle.ts"]),
    // floor.ts loads a script element, which reports through DOM load and error events.
    promiseBridge(["src/obsidian/floor.ts"]),
    {
      // plain code throws these; startup reports them through Effect.die and plain notice code, never as a typed failure
      files: ["src/core/graph.ts", "src/core/startup-failure.ts"],
      rules: { "effecttsgo/extends-native-error": "off" },
    },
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
