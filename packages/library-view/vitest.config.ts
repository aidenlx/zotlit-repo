import { fileURLToPath } from "node:url";

import { sqlPlugin } from "@zotlit/config/sql-module";
import { buildConstants } from "@zotlit/config/vitest";
import { defineConfig } from "@zotlit/obsidian-kit/vitest";

export default defineConfig(
  { packageRoot: import.meta.dirname },
  {
    resolve: {
      alias: {
        "@chenglou/pretext": fileURLToPath(
          import.meta
            .resolve("@zotlit/query-views/package.json")
            .replace(/package\.json$/, "__mocks__/pretext.ts"),
        ),
      },
    },
    define: buildConstants,
    plugins: [sqlPlugin()],
    test: {
      include: ["src/**/*.test.ts"],
      environment: "node",
      clearMocks: true,
    },
  },
);
