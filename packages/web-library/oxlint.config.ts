import { defineConfig } from "oxlint";

import baseConfig, { nodeFreeGlobals } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  overrides: [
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
                  "The sync engine sends each request through the HttpClient that its caller provides. Use `HttpClient` from `effect/http`, as src/api-client.ts does.",
              },
            ],
            checkGlobalObject: true,
          },
        ],
      },
    },
  ],
});
