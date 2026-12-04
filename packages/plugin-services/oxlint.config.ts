import { defineConfig } from "oxlint";

import baseConfig, { nodeGlobals, promiseBridge } from "@zotlit/config/oxlint";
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
    // The settings handoff slot stores a Promise that callers outside Effect await.
    promiseBridge(["src/obsidian/settings/service.ts"]),
    ...pluginCodeOverrides({
      testImports: pluginTestImports,
      services: ["src/**"],
    }),
    {
      // Date adapter: Obsidian's YAML frontmatter can hand in a Date.
      files: [
        "src/core/note-index/frontmatter-date.ts",
        "src/core/note-index/frontmatter-date.test.ts",
      ],
      rules: {
        "effecttsgo/global-date": "off",
        "no-restricted-globals": ["error", nodeGlobals],
      },
    },
    {
      // The tab runner forks each fiber into the tab layer's Scope, so closing it ends its runs.
      files: ["src/obsidian/setting-tab/effect-tab.ts"],
      rules: { "zotlit-services/scoped-runner": "off" },
    },
  ],
});
