import { defineConfig } from "vitest/config";

import { testDefaults } from "@zotlit/config/vitest";

import { instrumentOperations } from "./scripts/instrument-work.ts";

export default defineConfig({
  test: {
    ...testDefaults,
    environment: "node",
    projects: [
      {
        extends: true,
        test: {
          name: "highest",
          include: ["src/**/*.test.ts"],
          exclude: [
            ...testDefaults.exclude,
            "src/rate-fuzz.test.ts",
            "src/operation-cost.test.ts",
          ],
        },
      },
      {
        extends: true,
        plugins: [
          {
            name: "observe-query-work",
            enforce: "pre",
            transform: instrumentOperations,
          },
        ],
        test: {
          name: "work",
          include: ["src/rate-fuzz.test.ts", "src/operation-cost.test.ts"],
          server: { deps: { inline: ["re2js"] } },
        },
      },
      {
        extends: true,
        test: {
          name: "lowest",
          include: [
            "src/query-items.test.ts",
            "src/query-annotations.test.ts",
            "src/query-attachments.test.ts",
            "src/query-relations.test.ts",
            "src/parity.test.ts",
          ],
          env: { ZOTLIT_SCENARIO_LAYOUT: "lowest" },
        },
      },
    ],
  },
});
