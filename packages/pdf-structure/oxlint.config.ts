import { defineConfig } from "oxlint";

import {
  jsPlugin,
  nodeAllowed,
  nonEffectConfig,
  scriptImports,
} from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [nonEffectConfig],
  jsPlugins: [jsPlugin("oxlint-plugin-logging.ts")],
  overrides: [
    // The parity oracle runs in Node.
    nodeAllowed(["oracle/**"]),
    nodeAllowed(["scripts/**"]),
    {
      files: ["scripts/**"],
      rules: { "no-restricted-imports": ["error", scriptImports] },
    },
    {
      files: ["src/**"],
      rules: { "zotlit-logging/effect-logging-only": "error" },
    },
  ],
});
