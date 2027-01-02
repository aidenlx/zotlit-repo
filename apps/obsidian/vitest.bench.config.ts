import { resolve } from "node:path";

import { sqlPlugin } from "@zotlit/config/sql-module";
import { buildConstants } from "@zotlit/config/vitest";
import { defineConfig } from "@zotlit/obsidian-kit/vitest";
import { MESSAGES_DIRECTORY } from "@zotlit/plugin-messages/language-pack-options";
import { languagePacks } from "@zotlit/scripts/shell/embedded-worker";

import { acceptedBinaries } from "./scripts/accepted-binaries.ts";

const packageRoot = import.meta.dirname;

export default defineConfig(
  { packageRoot, messages: false },
  {
    resolve: {
      alias: {
        "virtual:citation-parse-worker": resolve(
          packageRoot,
          "__mocks__/worker-script.ts",
        ),
        "virtual:webp-encoder-worker": resolve(
          packageRoot,
          "__mocks__/pack-script.ts",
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
        "virtual:citation-engine-worker": resolve(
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
    ],
    test: {
      include: ["src/**/*.bench.ts"],
      environment: "node",
      testTimeout: 0,
      fileParallelism: false,
    },
  },
);
