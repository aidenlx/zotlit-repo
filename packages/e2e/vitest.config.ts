import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

import { sqlPlugin } from "@zotlit/config/sql-module";
import { buildConstants } from "@zotlit/config/vitest";

import { pageTransform } from "./page-transform.ts";
import { e2eResultsDir } from "./src/results-dir.ts";
import TimedSequencer from "./src/timed-sequencer.ts";

export default defineConfig({
  plugins: [sqlPlugin()],
  oxc: pageTransform,
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "desktop",
          include: ["src/**/*.e2e.ts"],
          exclude: ["src/paired-*.e2e.ts", "src/**/*.{mobile,ios,walk}.e2e.ts"],
          globalSetup: ["./src/container-obsidian.ts"],
        },
      },
      {
        extends: true,
        define: buildConstants,
        resolve: {
          alias: {
            obsidian: fileURLToPath(
              import.meta.resolve("@zotlit/obsidian-kit/__mocks__/obsidian.ts"),
            ),
          },
        },
        test: {
          name: "paired",
          include: ["src/paired-*.e2e.ts"],
          globalSetup: ["./src/container-obsidian.ts", "./src/paired-setup.ts"],
        },
      },
    ],
    setupFiles: ["./src/run-hold.ts", "./src/run-vault-guard-setup.ts"],
    reporters: ["./src/reporter.ts", "json"],
    outputFile: { json: join(e2eResultsDir(), "results.json") },
    environment: "node",
    cache: false,
    fileParallelism: false,
    sequence: { sequencer: TimedSequencer },
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
