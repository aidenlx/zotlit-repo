import { defineConfig } from "oxlint";

import baseConfig, { baseImports, nodeAllowed } from "@zotlit/config/oxlint";
import { restrictImports } from "@zotlit/config/restrict-imports";

export default defineConfig({
  extends: [baseConfig],
  overrides: [
    // Test support, which runs in Node.
    nodeAllowed(["**/*"]),
    {
      // A case goes through the exports of the package, as a test of another package does. The audience and issuer case builds startApi of ./api.ts, because the stand-in issues tokens for its one api resource only.
      files: ["src/**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(baseImports, {
            add: [
              {
                regex: "^\\./(auth|browser|cloud|cors|files|loopback)\\.ts$",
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
