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

const SERVICES = ["src/*/cli/**", "src/desktop/view/customize.ts"];

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: [...pluginCodeJsPlugins, "./src/core/lint/oxlint-plugin.ts"],
  rules: {
    ...pluginCodeRules(runtimeImports),
    "zotlit-workbench/no-controller-source-slice": "error",
  },
  overrides: [
    // the checks compare two freshness version maps as JSON text
    jsonWireText([
      "src/desktop/cli/check-plain-document.ts",
      "src/desktop/cli/check-profile-document.ts",
    ]),
    ...pluginCodeOverrides({
      testImports: pluginTestImports,
      services: SERVICES,
    }),
    {
      // The note preview uses the app's Properties classes, as the editor does.
      files: ["src/desktop/view/preview/markdown.tsx"],
      rules: {
        "zotlit-css/no-obsidian-class": "off",
        "shadcn/no-unknown-classes": "off",
      },
    },
    {
      // The rows and value pills use the app's Properties classes, as the editor does.
      files: [
        "src/obsidian/workbench-ui/match.chips.tsx",
        "src/obsidian/workbench-ui/property-list.tsx",
      ],
      rules: {
        "zotlit-css/no-obsidian-class": "off",
        "shadcn/no-unknown-classes": "off",
      },
    },
    {
      // Tests read their own LF fixtures and set up state that they then check.
      files: ["**/*.test.{ts,tsx}"],
      rules: { "zotlit-workbench/no-controller-source-slice": "off" },
    },
  ],
});
