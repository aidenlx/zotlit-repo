import { buildConstants } from "@zotlit/config/vitest";
import { defineConfig } from "@zotlit/obsidian-kit/vitest";

export default defineConfig(
  { packageRoot: import.meta.dirname, messages: false },
  {
    define: buildConstants,
    test: {
      include: ["src/**/*.bench.ts"],
      environment: "node",
      testTimeout: 0,
      fileParallelism: false,
    },
  },
);
