import { defineConfig } from "oxlint";

import baseConfig, { baseImports } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  plugins: ["node"],
  ignorePatterns: ["zotero-client/**"],
  overrides: [
    {
      files: ["src/**"],
      excludeFiles: ["**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              ...baseImports.patterns,
              {
                group: [
                  "@zotlit/db",
                  "@zotlit/db/**",
                  "@zotlit/drizzle-sqlite-wasm",
                  "@zotlit/drizzle-sqlite-wasm/**",
                  "drizzle-orm",
                  "drizzle-orm/**",
                  "@sqlite.org/sqlite-wasm",
                  "@sqlite.org/sqlite-wasm/**",
                ],
                message:
                  "This package holds no SQL. Return the value that the Zotero client stores, and let the importer of @zotlit/db/replica write it.",
              },
            ],
            paths: baseImports.paths,
          },
        ],
      },
    },
  ],
});
