import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig } from "vitest/config";

import { sqlPlugin } from "@zotlit/config/sql-module";
import { testDefaults } from "@zotlit/config/vitest";

const driverRequire = createRequire(
  createRequire(import.meta.url).resolve("@zotlit/sqlite"),
);
const sqliteWasmBrowserBuild = join(
  dirname(driverRequire.resolve("@sqlite.org/sqlite-wasm")),
  "index.mjs",
);

export default defineConfig({
  plugins: [sqlPlugin()],
  resolve: {
    alias: [
      {
        find: /^@sqlite\.org\/sqlite-wasm$/,
        replacement: sqliteWasmBrowserBuild,
      },
    ],
  },
  test: {
    ...testDefaults,
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
