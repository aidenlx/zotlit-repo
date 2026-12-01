import { defineConfig } from "oxlint";

import baseConfig, {
  nodeFreeGlobals,
  nodeAllowed,
  nodeImportFix,
  datePattern,
  valibotPattern,
} from "@zotlit/config/oxlint";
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
    // The desktop body, which loads on desktop only.
    nodeAllowed(["src/zt-body.ts"]),
    {
      // The entry picks the desktop or the Mobile body.
      files: ["src/zt-main.ts"],
      rules: { "zotlit-runtime/no-app-kind-branch": "off" },
    },
    ...pluginCodeOverrides({ testImports: pluginTestImports }),
    {
      files: ["src/obsidian/**"],
      // Tests run in Node.
      excludeFiles: ["**/*.test.ts"],
      rules: {
        "no-restricted-globals": ["error", nodeFreeGlobals],
        "zotlit-runtime/no-node-builtin": ["error", { message: nodeImportFix }],
      },
    },
    {
      files: ["vite.config.ts"],
      rules: {
        "effecttsgo/global-console": "off",
        "effecttsgo/global-console-in-effect": "off",
      },
    },
    {
      // The rule tests import the Oxlint plugins from packages/config by path.
      files: ["src/lint/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          { patterns: [datePattern, valibotPattern] },
        ],
      },
    },
    {
      // Node runs the scripts from source, where the @/ alias does not resolve.
      files: ["scripts/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          { patterns: [datePattern, valibotPattern] },
        ],
        "zotlit-imports/no-restricted-module": [
          "error",
          {
            modules: [
              {
                files: ["**/apps/obsidian/src/**"],
                allowTypeImports: true,
                message:
                  "Scripts stay independent of plugin code; a check of plugin code is a Vitest test under src/.",
              },
            ],
          },
        ],
      },
    },
  ],
});
