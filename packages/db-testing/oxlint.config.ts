import { defineConfig } from "oxlint";

import {
  nodeAllowed,
  nodeFreeGlobals,
  nonEffectConfig,
} from "@zotlit/config/oxlint";

const conformanceFix =
  "The driver conformance suite also runs against SQLite-WASM in a Worker, where Node is absent. Take the value from the ConformanceConnection that the caller passes in.";

export default defineConfig({
  extends: [nonEffectConfig],
  overrides: [
    // Test support, which runs in Node.
    nodeAllowed(["**/*"]),
    {
      files: ["src/conformance.ts", "src/conformance/**"],
      rules: {
        "no-restricted-globals": ["error", nodeFreeGlobals],
        "zotlit-runtime/no-node-builtin": [
          "error",
          { message: conformanceFix },
        ],
      },
    },
  ],
});
