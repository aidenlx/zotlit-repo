import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "@zotlit/obsidian-kit/vitest";
import { READER_MESSAGES_DIRECTORY } from "@zotlit/reader-messages/language-pack-options";
import { languagePacks } from "@zotlit/scripts/shell/embedded-worker";

import { buildDefines } from "./build-defines.ts";

const packageRoot = import.meta.dirname;

export default defineConfig(
  { packageRoot, messages: false },
  {
    resolve: {
      alias: {
        "@zotlit/plugin-messages": READER_MESSAGES_DIRECTORY,
        "@zotlit/pdfjs/viewer": resolve(
          packageRoot,
          "__mocks__/pdfjs-viewer.ts",
        ),
      },
    },
    define: buildDefines(true),
    plugins: [
      languagePacks({
        plugin: "reader",
        dir: READER_MESSAGES_DIRECTORY,
        pack: undefined,
      }),
    ],
    test: {
      include: ["src/**/*.test.ts"],
      environment: "node",
      clearMocks: true,
      globalSetup: [
        fileURLToPath(
          import.meta.resolve("@zotlit/reader-messages/vitest-setup"),
        ),
      ],
    },
  },
);
