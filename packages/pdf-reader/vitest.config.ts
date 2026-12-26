import { defineConfig } from "@zotlit/config/vitest";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "lint/**/*.test.ts"],
    environment: "node",
  },
});
