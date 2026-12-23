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
    // The command that makes the records of the training data runs in Node.
    nodeAllowed(["scripts/**"]),
    {
      files: ["scripts/**"],
      rules: { "no-restricted-imports": ["error", scriptImports] },
    },
    {
      files: ["oracle/extract.mjs"],
      rules: {
        // the oracle drives the untyped pdf.js internals of a Zotero checkout outside this repository
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-return": "off",
        "typescript/no-unsafe-argument": "off",
      },
    },
    {
      files: ["src/**"],
      rules: { "zotlit-logging/effect-logging-only": "error" },
    },
  ],
  // The pinned port is upstream code, copied verbatim.
  ignorePatterns: ["src/vendor/*.js"],
});
