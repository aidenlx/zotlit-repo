import { defineConfig } from "@zotlit/obsidian-kit/vitest";

export default defineConfig(
  { packageRoot: import.meta.dirname, messages: false },
  {
    test: {
      include: ["src/**/*.test.ts"],
      environment: "node",
    },
  },
);
