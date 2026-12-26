import { defineConfig } from "@zotlit/config/vitest";
import { obsidianMock } from "@zotlit/obsidian-kit/vitest";

export default defineConfig({
  resolve: {
    alias: {
      obsidian: obsidianMock,
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
