import { join } from "node:path";
import { defineConfig } from "vitest/config";

import { pageTransform } from "./page-transform.ts";
import { e2eResultsDir } from "./src/results-dir.ts";

export default defineConfig({
  oxc: pageTransform,
  test: {
    include: ["src/ios-reader/**/*.ios.e2e.ts"],
    globalSetup: ["./src/ios-reader/ios-reader-setup.ts"],
    setupFiles: ["./src/ios-reader/evidence.ts"],
    reporters: ["./src/reporter.ts", "json"],
    outputFile: { json: join(e2eResultsDir(), "results.json") },
    environment: "node",
    fileParallelism: false,
    testTimeout: 180000,
  },
});
