import { join } from "node:path";
import { defineConfig } from "vitest/config";

import { pageTransform } from "./page-transform.ts";
import { e2eResultsDir } from "./src/results-dir.ts";

export default defineConfig({
  oxc: pageTransform,
  test: {
    include: ["src/mobile/**/*.mobile.e2e.ts"],
    globalSetup: ["./src/mobile/mobile-setup.ts"],
    setupFiles: ["./src/mobile/fresh-vault.ts"],
    reporters: ["./src/reporter.ts", "json"],
    outputFile: { json: join(e2eResultsDir(), "results.json") },
    environment: "node",
    fileParallelism: false,
    testTimeout: 300000,
    hookTimeout: 600000,
  },
});
