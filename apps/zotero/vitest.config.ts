import { defineConfig } from "vitest/config";

import { buildConstants, testDefaults } from "@zotlit/config/vitest";

export default defineConfig({
  define: buildConstants,
  test: {
    ...testDefaults,
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    environment: "node",
  },
});
