import { defineConfig } from "oxlint";

import { PACKAGE_IGNORE_PATTERNS } from "@zotlit/config/lint-ignores";
import { baseImports, nonEffectConfig } from "@zotlit/config/oxlint";
import { restrictImports } from "@zotlit/config/restrict-imports";

export default defineConfig({
  extends: [nonEffectConfig],
  plugins: ["node"],
  ignorePatterns: [...PACKAGE_IGNORE_PATTERNS["packages/zotero-compat"]],
  overrides: [
    {
      files: ["src/**"],
      excludeFiles: ["**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(baseImports, {
            add: [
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
          }),
        ],
      },
    },
  ],
});
