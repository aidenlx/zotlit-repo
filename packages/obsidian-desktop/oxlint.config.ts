import { defineConfig } from "oxlint";

import baseConfig, {
  fileSystemAdapterPath,
  nodeAllowed,
} from "@zotlit/config/oxlint";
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
  rules: pluginCodeRules(
    restrictImports(runtimeImports, { allow: [fileSystemAdapterPath] }),
  ),
  overrides: [
    // The desktop-only helpers, which need Node or Electron.
    nodeAllowed(["**/*"]),
    ...pluginCodeOverrides(),
  ],
});
