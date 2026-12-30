import { buildConstants, defineConfig } from "@zotlit/config/vitest";

import { obsidianStandIn } from "./test/vite.ts";

export default defineConfig({
  define: buildConstants,
  resolve: { alias: obsidianStandIn },
  test: {
    include: ["src/**/*.test.ts", "build/**/*.test.ts", "lint/**/*.test.ts"],
    environment: "node",
  },
});
