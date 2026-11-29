import preact from "@preact/preset-vite";
import { join, resolve } from "node:path";
import { defineConfig } from "vitest/config";

import { testDefaults } from "@zotlit/config/vitest";
import { obsidianMock, obsidianSetupFile } from "@zotlit/obsidian-kit/vitest";
import { effectEntry } from "@zotlit/plugin-kernel/vite";
import { PLUGIN_KERNEL, pluginPackages } from "@zotlit/scripts/plugin-packages";

import { ACCEPTED_BINARIES } from "./scripts/accepted-binaries.ts";

const packageRoot = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: {
      obsidian: obsidianMock,
      "virtual:citation-parse-worker": resolve(
        packageRoot,
        "__mocks__/worker-source.ts",
      ),
      "virtual:zotero-reads-worker": resolve(
        packageRoot,
        "__mocks__/worker-source.ts",
      ),
      "virtual:zotero-reads-web-worker": resolve(
        packageRoot,
        "__mocks__/worker-thunk.ts",
      ),
      "virtual:floor-piece": resolve(packageRoot, "__mocks__/floor-piece.ts"),
    },
  },
  define: {
    __PLUGIN_ID__: JSON.stringify("zotlit"),
    __DEV__: JSON.stringify(true),
    __ANNOTATION_SUGGESTER_ENABLED__: JSON.stringify(true),
    __DOCS_SITE_URL__: JSON.stringify("https://zotlit.aidenlx.site"),
    __ACCEPTED_BINARIES__: JSON.stringify(ACCEPTED_BINARIES),
  },
  plugins: [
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
    include: ["scripts/phone-search/run.phone.ts"],
    environment: "node",
    setupFiles: [obsidianSetupFile],
    testTimeout: 0,
    fileParallelism: false,
  },
});
