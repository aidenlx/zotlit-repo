import { defineConfig } from "oxlint";

import baseConfig, { nodeFreeGlobals } from "@zotlit/config/oxlint";
import { secretAtSource } from "@zotlit/config/oxlint-secrets";

export default defineConfig({
  extends: [baseConfig],
  overrides: [
    secretAtSource,
    {
      // a fixture throws it inside the fake HTTP server, never an Effect failure
      files: ["src/__fixtures__/workload-cases.ts"],
      rules: { "effecttsgo/extends-native-error": "off" },
    },
    {
      files: ["src/**"],
      excludeFiles: ["**/*.test.ts", "src/__fixtures__/**"],
      rules: {
        "no-restricted-globals": [
          "error",
          {
            globals: [
              ...nodeFreeGlobals.globals,
              {
                name: "fetch",
                message:
                  "The sync engine sends each request with the fetch that its caller passes. Use the `fetch` of WebApiClientOptions (src/api-client.ts).",
              },
            ],
            checkGlobalObject: true,
          },
        ],
      },
    },
  ],
});
