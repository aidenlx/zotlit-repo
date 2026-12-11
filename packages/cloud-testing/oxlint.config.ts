import { defineConfig } from "oxlint";

import baseConfig, { baseImports, nodeAllowed } from "@zotlit/config/oxlint";
import { restrictImports } from "@zotlit/config/restrict-imports";

export default defineConfig({
  extends: [baseConfig],
  overrides: [
    nodeAllowed(["**/*"]),
    {
      files: ["src/**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(baseImports, {
            add: [
              {
                regex:
                  "^\\./(api|auth|browser|cloud|cors|files|loopback)\\.ts$",
                allowTypeImports: true,
                message:
                  "Import the stand-in from ./index.ts, as a test of another package does.",
              },
            ],
          }),
        ],
      },
    },
  ],
});
