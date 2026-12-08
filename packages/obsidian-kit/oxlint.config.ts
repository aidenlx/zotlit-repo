import { defineConfig } from "oxlint";

import baseConfig, {
  promiseBridge,
  datePattern,
  zustandPattern,
  itemQuerySchemaPaths,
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
    // Obsidian modals answer through callbacks that a Promise-returning API awaits.
    promiseBridge(["src/modal-answer.ts"]),
    // The view runner returns a Promise to the Obsidian view lifecycle.
    promiseBridge(["src/view-runner.ts"]),
    ...pluginCodeOverrides({ testImports: pluginTestImports }),
    {
      // The kit components own the look that call sites may not restyle (DESIGN.md).
      files: ["src/components/**"],
      rules: {
        "shadcn/no-restyle": "off",
        "shadcn/require-static-classes": "off",
      },
    },
    {
      // The capability tags themselves read the App.
      files: ["src/obsidian-*.ts"],
      rules: { "zotlit-services/obsidian-capabilities": "off" },
    },
    {
      // The wrappers hand Obsidian's own control classes to the rest of the plugin.
      files: ["src/components/obsidian/**"],
      rules: {
        "zotlit-css/no-obsidian-class": "off",
        "shadcn/no-unknown-classes": "off",
      },
    },
    {
      // The one module that wraps Obsidian's popover itself.
      files: ["src/hover-popover.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [datePattern, zustandPattern],
            paths: itemQuerySchemaPaths,
          },
        ],
      },
    },
    {
      // This stand-in implements the instanceOf helper that the rule requires.
      files: ["vitest.setup.js"],
      rules: { "zotlit-obsidian/no-cross-window-instanceof": "off" },
    },
    {
      files: ["src/disposables.ts"],
      rules: { "zotlit-obsidian/no-global-timer": "off" },
    },
  ],
});
