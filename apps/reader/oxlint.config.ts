import { defineConfig } from "oxlint";

import { nonEffectConfig, preactPresetPath } from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  readerImports,
} from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";

export default defineConfig({
  extends: [nonEffectConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(readerImports),
  overrides: [
    {
      files: ["src/main.ts"],
      rules: { "zotlit-runtime/no-app-kind-branch": "off" },
    },
    ...pluginCodeOverrides({ imports: readerImports }),
    {
      files: ["vite.config.ts"],
      rules: {
        "zotlit-build/strict-execution-order": "error",
        "effecttsgo/global-console": "off",
        "effecttsgo/global-console-in-effect": "off",
        "no-restricted-imports": [
          "error",
          restrictImports(readerImports, { allow: [preactPresetPath] }),
        ],
      },
    },
  ],
});
