import { buildConstants, defineConfig } from "@zotlit/config/vitest";

export default defineConfig({
  define: buildConstants,
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    environment: "node",
  },
});
