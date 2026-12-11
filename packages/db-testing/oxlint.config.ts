import { defineConfig } from "oxlint";

import { nodeAllowed, nonEffectConfig } from "@zotlit/config/oxlint";

const conformanceFix =
  "Only src/fixtures.ts, src/scenario/ and src/web-api.ts of @zotlit/db-testing run in Node. The driver conformance suite also runs against SQLite-WASM in a Worker, where Node is absent: take the value from the ConformanceConnection that the caller passes in, or put Node-only test support in one of those files.";

export default defineConfig({
  extends: [nonEffectConfig],
  overrides: [
    {
      files: ["src/**"],
      rules: {
        "zotlit-runtime/no-node-builtin": [
          "error",
          { message: conformanceFix },
        ],
      },
    },
    // The scenario and Web API fixtures, which run in Node.
    nodeAllowed(["src/fixtures.ts", "src/scenario/**", "src/web-api.ts"]),
  ],
});
