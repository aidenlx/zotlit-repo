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
          new URL("./__mocks__/pretext.ts", import.meta.url),
        ),
      },
    },
    define: buildConstants,
    plugins: [sqlPlugin()],
    test: {
      include: ["src/**/*.bench.ts"],
      testTimeout: 0,
      fileParallelism: false,
      environment: "node",
      clearMocks: true,
    },
  },
);
