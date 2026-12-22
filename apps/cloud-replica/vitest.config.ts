import { defineConfig } from "vitest/config";

import { sqlPlugin } from "@zotlit/config/sql-module";
import { testDefaults } from "@zotlit/config/vitest";

export default defineConfig({
  plugins: [sqlPlugin()],
  test: {
    ...testDefaults,
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    environment: "node",
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
