import { defineConfig } from "oxlint";

import baseConfig, {
  promiseBridge,
  nodeFreeGlobals,
  nodeAllowed,
  nodeImportFix,
  parentImportPattern,
} from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  pluginTestImports,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";

// A relative path reaches files that the @/ alias does not.
const relativeImports = restrictImports(pluginTestImports, {
  allow: [parentImportPattern],
});

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    {
      files: ["vite.config.ts", "vite.mobile.config.ts"],
      rules: { "zotlit-build/strict-execution-order": "error" },
    },
    // The Node scripts of this app run outside the plugin Effect program.
    promiseBridge(["scripts/**"]),
    {
      // The start-up wrapper runs before the plugin's Effect runtime exists.
      files: ["src/obsidian/mobile-fixture-marker.ts"],
      rules: { "effecttsgo/schema-sync": "off" },
    },
    // The desktop body, which loads on desktop only.
    nodeAllowed(["src/zt-body.ts"]),
    {
      // The entry picks the desktop or the Mobile body.
      files: ["src/zt-main.ts"],
      rules: { "zotlit-runtime/no-app-kind-branch": "off" },
    },
    ...pluginCodeOverrides(),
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
      rules: { "no-restricted-imports": ["error", relativeImports] },
    },
    {
      // Node runs the scripts from source, where the @/ alias does not resolve.
      files: ["scripts/**"],
      rules: {
        "no-restricted-imports": ["error", relativeImports],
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
    {
      // zt-main.ts reads these actions before it loads the body of the plugin.
      files: ["src/obsidian/link-actions.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(runtimeImports, {
            add: [
              {
                group: [
                  "**",
                  "!@zotlit/account/core/callback-action.ts",
                  "!@zotlit/protocol/actions",
                ],
                message:
                  "zt-main.ts reads the early link actions before it loads the body of the plugin, so this file imports only modules that import nothing: @zotlit/account/core/callback-action.ts and @zotlit/protocol/actions. Add the action there.",
              },
            ],
          }),
        ],
      },
    },
  ],
});
