import { fileURLToPath } from "node:url";
import type {
  ViteUserConfigExport,
  ViteUserConfigFnPromise,
} from "vitest/config";
import { configDefaults, mergeConfig } from "vitest/config";

import {
  DEFAULT_TEST_TZ,
  TEST_LEAKS_ENV,
  TEST_TZ_ENV,
} from "./vitest-diagnostics.ts";

function ownFile(name: string): string {
  const extension = import.meta.filename.endsWith(".ts") ? "ts" : "js";
  return fileURLToPath(new URL(`./${name}.${extension}`, import.meta.url));
}

export const buildConstants = {
  __PLUGIN_ID__: JSON.stringify("zotlit"),
  __DEV__: JSON.stringify(true),
  __WEB_API_URL_OVERRIDE__: JSON.stringify(true),
  __CLOUD_LINE__: JSON.stringify("beta"),
  __CLOUD_FILES__: JSON.stringify(true),
  __ANNOTATION_SUGGESTER_ENABLED__: JSON.stringify(true),
  __DOCS_SITE_URL__: JSON.stringify("https://zotlit.com"),
  __ACCEPTED_BINARIES__: JSON.stringify({}),
  __PACK_RELEASES__: JSON.stringify({
    core: { repo: "zotlit/core-pack", version: "9.1.0", bytes: 25_000_000 },
    reader: { repo: "zotlit/reader-pack", version: "9.1.0", bytes: 4_000_000 },
    pandoc: { repo: "zotlit/pandoc-pack", version: "9.2.0", bytes: 16_000_000 },
  }),
};

/** The diagnostics reporter writes the job summary; this one keeps only the annotations of failed tests. */
const githubActionsReporter: [
  "github-actions",
  { jobSummary: { enabled: boolean } },
] = ["github-actions", { jobSummary: { enabled: false } }];

export const TEST_WORKERS = 4;

const testDefaults = {
  maxWorkers: TEST_WORKERS,
  testTimeout: process.env.GITHUB_ACTIONS ? 15_000 : 5_000,
  fsModuleCachePath: "node_modules/.vitest-cache",
  exclude: ["**/node_modules/**", "**/.git/**", "**/.scratch/**"],
  globalSetup: process.env.GITHUB_ACTIONS
    ? []
    : [ownFile("vitest-memory-gate")],
  reporters: [
    ...configDefaults.reporters.map((reporter) =>
      reporter === "github-actions" ? githubActionsReporter : reporter,
    ),
    ownFile("vitest-diagnostics"),
  ],
  env: { TZ: process.env[TEST_TZ_ENV] || DEFAULT_TEST_TZ },
  detectAsyncLeaks: process.env[TEST_LEAKS_ENV] === "1",
};

/** Merges a config over the shared test defaults with Vite's `mergeConfig`: a value for a default list, such as `reporters`, adds to that list. */
export function defineConfig(
  config: ViteUserConfigExport,
): ViteUserConfigFnPromise {
  return async (env) =>
    mergeConfig(
      { test: testDefaults },
      typeof config === "function" ? await config(env) : await config,
    );
}
