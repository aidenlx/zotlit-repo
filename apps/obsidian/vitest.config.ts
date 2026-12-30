import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { sqlPlugin } from "@zotlit/config/sql-module";
import { buildConstants } from "@zotlit/config/vitest";
import { defineConfig } from "@zotlit/obsidian-kit/vitest";
import { MESSAGES_DIRECTORY } from "@zotlit/plugin-messages/language-pack-options";
import { languagePacks } from "@zotlit/scripts/shell/embedded-worker";

import { acceptedBinaries } from "./scripts/accepted-binaries.ts";

const packageRoot = import.meta.dirname;

const HAPPY_DOM_NATIVE_RESPONSE_FILES = [
  "src/services/citations/document-citation-set.integration.test.ts",
  "src/obsidian/mobile/host.query-block.test.ts",
];

export default defineConfig(
  { packageRoot },
  {
    resolve: {
      alias: {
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
      environment: "node",
      clearMocks: true,
      projects: [
        {
          extends: true,
          test: {
            include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
            exclude: HAPPY_DOM_NATIVE_RESPONSE_FILES,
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
  },
);
