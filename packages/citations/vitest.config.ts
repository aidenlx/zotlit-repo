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
      clearMocks: true,
      projects: [
        {
          extends: true,
          test: {
            include: ["src/**/*.test.ts"],
            exclude: ["src/**/*.pandoc.test.ts"],
          },
        },
        {
          extends: true,
          test: {
            name: "pandoc",
            include: ["src/**/*.pandoc.test.ts"],
            environment: "happy-dom",
          },
        },
      ],
    },
  },
);
