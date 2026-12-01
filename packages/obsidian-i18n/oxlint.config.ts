import { defineConfig } from "oxlint";

import { baseImports } from "@zotlit/config/oxlint";
import baseConfig, { nodeAllowed } from "@zotlit/config/oxlint";

const buildFiles = [
  "bin.mjs",
  "src/cli-main.ts",
  "src/cli.ts",
  "src/compiler.ts",
  "src/vite.ts",
  "src/test-fixtures.ts",
];

export default defineConfig({
  overrides: [
    // The build-time files, which run in Node.
    nodeAllowed(buildFiles),
    {
      files: ["src/**"],
      // Build files and tests may import the Inlang compiler.
      excludeFiles: [...buildFiles, "**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              ...baseImports.patterns,
              {
                group: ["@inlang/**"],
                message:
                  "Plugins bundle this file with the Language Pack runtime. Import the Inlang compiler in src/compiler.ts, behind the ./compiler and ./vite build entries.",
              },
            ],
            paths: baseImports.paths,
          },
        ],
      },
    },
  ],
  extends: [baseConfig],
});
