import { sqlPlugin } from "@zotlit/config/sql-module";
import { defineConfig } from "@zotlit/config/vitest";

export default defineConfig({
  plugins: [sqlPlugin()],
  test: {
    include: ["lib/**/*.test.ts"],
    environment: "node",
  },
});
