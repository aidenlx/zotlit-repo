import { defineConfig } from "oxlint";

import baseConfig, { jsPlugin, nodeAllowed } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  jsPlugins: [jsPlugin("oxlint-plugin-logging.ts")],
  overrides: [
    nodeAllowed(["oracle/**"]),
    {
      files: ["src/**"],
      rules: { "zotlit-logging/effect-logging-only": "error" },
    },
  ],
  ignorePatterns: ["src/vendor/*.js"],
});
