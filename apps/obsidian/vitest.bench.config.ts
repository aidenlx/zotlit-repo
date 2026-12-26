import preact from "@preact/preset-vite";
import { join, resolve } from "node:path";
import { defineConfig } from "vitest/config";

import { sqlPlugin } from "@zotlit/config/sql-module";
import { buildConstants, testDefaults } from "@zotlit/config/vitest";
import {
  obsidianMock,
  obsidianSetupFile,
  reactDependents,
} from "@zotlit/obsidian-kit/vitest";
import { effectEntry } from "@zotlit/plugin-kernel/vite";
import { MESSAGES_DIRECTORY } from "@zotlit/plugin-messages/language-pack-options";
import { PLUGIN_KERNEL, pluginPackages } from "@zotlit/scripts/plugin-packages";
import { languagePacks } from "@zotlit/scripts/shell/embedded-worker";

import { acceptedBinaries } from "./scripts/accepted-binaries.ts";

const packageRoot = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: {
      obsidian: obsidianMock,
      "virtual:citation-parse-worker": resolve(
        packageRoot,
        "__mocks__/worker-script.ts",
      ),
      "virtual:attachment-store-worker": resolve(
        packageRoot,
        "__mocks__/worker-script.ts",
      ),
      "virtual:zotero-reads-worker": resolve(
        packageRoot,
        "__mocks__/worker-script.ts",
      ),
      "virtual:pdf-outline-worker": resolve(
        packageRoot,
        "__mocks__/worker-script.ts",
      ),
      "virtual:pandoc-filter": resolve(
        packageRoot,
        "__mocks__/pandoc-filter.ts",
      ),
      "virtual:zotero-reads-web-worker": resolve(
        packageRoot,
        "__mocks__/worker-script.ts",
      ),
      "virtual:floor-piece": resolve(packageRoot, "__mocks__/floor-piece.ts"),
    },
  },
  define: {
    ...buildConstants,
    __DEV__: JSON.stringify(false),
    __ACCEPTED_BINARIES__: JSON.stringify(acceptedBinaries()),
  },
  plugins: [
    sqlPlugin(),
    languagePacks({
      plugin: "zotlit",
      dir: MESSAGES_DIRECTORY,
      pack: undefined,
    }),
    effectEntry("renderer", {
      vitest: true,
      scopes: [
        resolve(packageRoot, "src"),
        resolve(packageRoot, "scripts"),
        ...pluginPackages(packageRoot)
          .filter(({ name }) => name !== PLUGIN_KERNEL)
          .map(({ root }) => join(root, "src")),
      ],
    }),
    preact(),
  ],
  test: {
    ...testDefaults,
    include: ["src/**/*.bench.ts"],
    environment: "node",
    server: {
      deps: {
        inline: reactDependents(import.meta.dirname),
      },
    },
    setupFiles: [obsidianSetupFile],
    testTimeout: 0,
    fileParallelism: false,
  },
});
