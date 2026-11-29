import { defineConfig } from "oxlint";

import baseConfig, {
  nodeAllowed,
  testBaselineOverrides,
  withoutFileSystemAdapter,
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
  rules: pluginCodeRules(withoutFileSystemAdapter(runtimeImports)),
  overrides: [
    nodeAllowed(["**/*"]),
    ...pluginCodeOverrides({ testImports: pluginTestImports }),
    ...testBaselineOverrides("packages/obsidian-desktop"),
  ],
});
