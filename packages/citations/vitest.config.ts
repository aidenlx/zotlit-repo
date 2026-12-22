import preact from "@preact/preset-vite";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

import { sqlPlugin } from "@zotlit/config/sql-module";
import { buildConstants, testDefaults } from "@zotlit/config/vitest";
import {
  obsidianMock,
  obsidianSetupFile,
  packageSource,
  reactDependents,
} from "@zotlit/obsidian-kit/vitest";
import { effectEntry } from "@zotlit/plugin-kernel/vite";

const pluginCode = [
  fileURLToPath(new URL("./src/", import.meta.url)),
  packageSource(import.meta.resolve("@zotlit/obsidian-kit/package.json")),
  packageSource(import.meta.resolve("@zotlit/obsidian-desktop/package.json")),
  packageSource(import.meta.resolve("@zotlit/zotero-reads/package.json")),
  packageSource(import.meta.resolve("@zotlit/plugin-services/package.json")),
  packageSource(import.meta.resolve("@zotlit/annotations/package.json")),
];

export default defineConfig({
  resolve: {
    alias: {
      obsidian: obsidianMock,
    },
  },
  define: buildConstants,
  plugins: [
    sqlPlugin(),
    effectEntry("renderer", { vitest: true, scopes: pluginCode }),
    preact(),
  ],
  test: {
    ...testDefaults,
    environment: "node",
    clearMocks: true,
    server: {
      deps: {
        inline: reactDependents(import.meta.dirname),
      },
    },
    setupFiles: [obsidianSetupFile],
    globalSetup: [
      ...testDefaults.globalSetup,
      fileURLToPath(
        import.meta.resolve("@zotlit/plugin-messages/vitest-setup"),
      ),
    ],
    projects: [
      {
        extends: true,
        test: {
          include: ["src/**/*.test.ts"],
          exclude: [...testDefaults.exclude, "src/**/*.pandoc.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "pandoc",
          include: ["src/**/*.pandoc.test.ts"],
          environment: "happy-dom",
        },
      },
    ],
  },
});
