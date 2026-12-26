import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { sqlPlugin } from "@zotlit/config/sql-module";
import { buildConstants } from "@zotlit/config/vitest";
import { defineConfig } from "@zotlit/obsidian-kit/vitest";

const require = createRequire(import.meta.url);
const sqliteWasmBrowserBuild = join(
  dirname(require.resolve("@sqlite.org/sqlite-wasm")),
  "index.mjs",
);

export default defineConfig(
  { packageRoot: import.meta.dirname, messages: false },
  {
    resolve: {
      alias: [
        {
          find: /^@sqlite\.org\/sqlite-wasm$/,
          replacement: sqliteWasmBrowserBuild,
        },
      ],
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
