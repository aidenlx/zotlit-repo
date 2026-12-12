import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    ...pluginCodeOverrides({
      services: ["src/core/**", "src/obsidian/**"],
    }),
    {
      files: ["src/core/callback-action.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(runtimeImports, {
            add: [
              {
                group: ["*", "**"],
                message:
                  "This file imports nothing: the host's list of early link actions (apps/obsidian/src/obsidian/link-actions.ts) reads it at start-up, before the account module graph loads. Write the value here, or read it in a file that the early list does not load.",
              },
            ],
          }),
        ],
      },
    },
  ],
});
