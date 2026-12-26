import { sqlPlugin } from "@zotlit/config/sql-module";
import { defineConfig } from "@zotlit/config/vitest";

export default defineConfig({
  plugins: [sqlPlugin()],
  test: {
    include: ["src/**/*.bench.ts"],
    environment: "node",
    testTimeout: 0,
    fileParallelism: false,
  },
});
