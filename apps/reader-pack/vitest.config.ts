import { defineConfig } from "@zotlit/config/vitest";

export default defineConfig({
  test: {
    include: ["scripts/**/*.test.ts"],
    environment: "node",
  },
});
