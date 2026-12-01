import { defineConfig } from "oxlint";

import baseConfig, { jsPlugin, nodeAllowed } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  jsPlugins: [jsPlugin("oxlint-plugin-logging.ts")],
  overrides: [
    // The parity oracle runs in Node.
    nodeAllowed(["oracle/**"]),
    {
      files: ["src/**"],
      rules: { "zotlit-logging/effect-logging-only": "error" },
    },
  ],
  // The pinned port is upstream code, copied verbatim.
  ignorePatterns: ["src/vendor/*.js"],
});
