import { defineConfig } from "oxlint";

import { baseImports } from "@zotlit/config/oxlint";
import {
  nodeAllowed,
  nonEffectConfig,
  promiseBridge,
} from "@zotlit/config/oxlint";
import { restrictImports } from "@zotlit/config/restrict-imports";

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
    // The Vite plugin runs in Node and awaits the listen callback of its server.
    promiseBridge(["src/vite.ts"]),
    // The build-time files, which run in Node.
    nodeAllowed(buildFiles),
    {
      files: ["src/**"],
      // Build files and tests may import the Inlang compiler.
      excludeFiles: [...buildFiles, "**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(baseImports, {
            add: [
              {
                group: ["@inlang/**"],
                message:
                  "Plugins bundle this file with the Language Pack runtime. Import the Inlang compiler in src/compiler.ts, behind the ./compiler and ./vite build entries.",
              },
            ],
          }),
        ],
      },
    },
  ],
  extends: [nonEffectConfig],
});
