import { buildConstants, defineConfig } from "@zotlit/config/vitest";

export default defineConfig({
  define: buildConstants,
  test: {
    include: ["src/**/*.test.ts", "build/**/*.test.ts", "lint/**/*.test.ts"],
    environment: "node",
  },
});
