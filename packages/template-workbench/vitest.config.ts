import { sqlPlugin } from "@zotlit/config/sql-module";
import { buildConstants } from "@zotlit/config/vitest";
import { defineConfig } from "@zotlit/obsidian-kit/vitest";

export default defineConfig(
  { packageRoot: import.meta.dirname },
  {
    define: buildConstants,
    plugins: [sqlPlugin()],
    test: {
      environment: "node",
      include: ["src/**/*.test.ts"],
      clearMocks: true,
    },
  },
);
