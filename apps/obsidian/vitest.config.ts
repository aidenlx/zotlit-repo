import preact from "@preact/preset-vite";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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

const HAPPY_DOM_NATIVE_RESPONSE_FILES = [
  "src/services/citations/document-citation-set.integration.test.ts",
  "src/obsidian/mobile/host.query-block.test.ts",
];

export default defineConfig({
  resolve: {
    alias: {
      obsidian: obsidianMock,
      "@chenglou/pretext": fileURLToPath(
        import.meta
          .resolve("@zotlit/query-views/package.json")
          .replace(/package\.json$/, "__mocks__/pretext.ts"),
      ),
      "virtual:replica-benchmark-digest": resolve(
        packageRoot,
        "__mocks__/worker-source.ts",
      ),
      "virtual:citation-parse-worker": resolve(
        packageRoot,
        "__mocks__/worker-script.ts",
      ),
      "virtual:attachment-store-worker": resolve(
        packageRoot,
        "__mocks__/pack-script.ts",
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
          include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
          exclude: [
            ...testDefaults.exclude,
            ...HAPPY_DOM_NATIVE_RESPONSE_FILES,
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "happy-dom-native-response",
          include: HAPPY_DOM_NATIVE_RESPONSE_FILES,
          environment: "./vitest.env.happy-dom-native-response.ts",
        },
      },
    ],
  },
});
