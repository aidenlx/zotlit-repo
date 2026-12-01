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

const SERVICES = [
  "src/*/note-feature/**",
  "src/*/note-import/**",
  "src/*/profile/**",
  "src/*/profile-selection/**",
  "src/*/template/**",
  "src/*/batch/*.ts",
];

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    // A modal dialog hands its answer to a Promise-returning Obsidian callback.
    promiseBridge(["src/desktop/profile/dialogs.ts"]),
    {
      // plain code throws it and Effect code treats it as a defect, never a typed failure
      files: ["src/core/template-preview/restore-template-data.ts"],
      rules: { "effecttsgo/extends-native-error": "off" },
    },
    ...pluginCodeOverrides({
      testImports: pluginTestImports,
      services: SERVICES,
    }),
  ],
});
