import { fileURLToPath } from "node:url";

export const buildConstants = {
  __PLUGIN_ID__: JSON.stringify("zotlit"),
  __DEV__: JSON.stringify(true),
  __WEB_API_URL_OVERRIDE__: JSON.stringify(true),
  __CLOUD_LINE__: JSON.stringify("beta"),
  __CLOUD_FILES__: JSON.stringify(true),
  __ANNOTATION_SUGGESTER_ENABLED__: JSON.stringify(true),
  __DOCS_SITE_URL__: JSON.stringify("https://zotlit.com"),
  __ACCEPTED_BINARIES__: JSON.stringify({}),
};

export const testDefaults = {
  maxWorkers: 4,
  testTimeout: process.env.GITHUB_ACTIONS ? 15_000 : 5_000,
  exclude: ["**/node_modules/**", "**/.git/**", "**/.scratch/**"],
  globalSetup: [
    fileURLToPath(
      new URL(
        import.meta.filename.endsWith(".ts")
          ? "./vitest-memory-gate.ts"
          : "./vitest-memory-gate.js",
        import.meta.url,
      ),
    ),
  ],
};
