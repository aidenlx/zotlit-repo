import { defineConfig } from "vitest/config";

import { testDefaults } from "@zotlit/config/vitest";

export default defineConfig({
  test: {
    ...testDefaults,
    include: ["src/**/*.bench.ts"],
    environment: "node",
    testTimeout: 0,
    fileParallelism: false,
  },
});
