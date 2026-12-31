import { sqlPlugin } from "@zotlit/config/sql-module";
import { buildConstants } from "@zotlit/config/vitest";

import { defineConfig } from "./vitest.preset.ts";

export default defineConfig(
  { packageRoot: import.meta.dirname },
  {
    plugins: [sqlPlugin()],
    define: buildConstants,
    test: {
      environment: "node",
      clearMocks: true,
      projects: [
        {
          extends: true,
          test: {
            include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
            exclude: ["src/**/*.dom.test.{ts,tsx}"],
          },
        },
        {
          extends: true,
          test: {
            name: "dom",
            include: ["src/**/*.dom.test.{ts,tsx}"],
            environment: "happy-dom",
          },
        },
      ],
    },
  },
);
