import { defineConfig } from "oxlint";

import { jsPlugin, nonEffectConfig } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [nonEffectConfig],
  jsPlugins: [jsPlugin("oxlint-plugin-logging.ts")],
  overrides: [
    {
      files: ["src/**"],
      rules: { "zotlit-logging/effect-logging-only": "error" },
    },
  ],
});
