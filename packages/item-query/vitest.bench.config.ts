import { defineConfig } from "vitest/config";

import { sqlPlugin } from "@zotlit/config/sql-module";
import { testDefaults } from "@zotlit/config/vitest";

export default defineConfig({
  plugins: [sqlPlugin()],
  test: {
    ...testDefaults,
    include: ["src/**/*.bench.ts"],
    environment: "node",
    testTimeout: 0,
    fileParallelism: false,
  },
});
