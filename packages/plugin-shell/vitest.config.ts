import { buildConstants } from "@zotlit/config/vitest";
import { defineConfig } from "@zotlit/obsidian-kit/vitest";

export default defineConfig(
  { packageRoot: import.meta.dirname },
  {
    define: buildConstants,
    test: {
      include: ["src/**/*.test.ts"],
      environment: "node",
      clearMocks: true,
    },
  },
);
