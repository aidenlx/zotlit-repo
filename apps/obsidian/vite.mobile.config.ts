import { dirname, resolve } from "node:path";
import { defineConfig } from "vite";

import { ZOTLIT_FLOOR } from "@zotlit/plugin-kernel/worker/zotlit-floor.ts";
import { MESSAGES_DIRECTORY } from "@zotlit/plugin-messages/language-pack-options";
import {
  embeddedWorker,
  languagePacks,
} from "@zotlit/scripts/shell/embedded-worker";
import { floorApis } from "@zotlit/scripts/shell/floor-apis";
import { floorSyntax } from "@zotlit/scripts/shell/floor-syntax";
import { BUILT_ROOTS } from "@zotlit/scripts/shell/plugins";

import { pluginBuildBase, pluginCode } from "./scripts/build-base.ts";
import {
  MOBILE_FLOOR_TARGETS,
  ZOTLIT_FLOOR_APIS,
} from "./scripts/floor-targets.ts";
import {
  attachmentStoreRoot,
  citationRoot,
  floorPieceRoot,
  webWorkerRoot,
} from "./scripts/web-worker.ts";

const root = BUILT_ROOTS.mobileHost;

export default defineConfig(({ mode }) => {
  const {
    resolve: resolveConfig,
    define,
    external,
    rendererPlugins,
  } = pluginBuildBase(mode, root.runtime, {
    cloudLine: process.env.ZOTLIT_CLOUD_LINE,
  });

  const citationRoots = {
    mode,
    define,
    resolve: resolveConfig,
    pack: undefined,
    scopes: pluginCode,
  };

  return {
    resolve: resolveConfig,
    define,
    build: {
      reportCompressedSize: false,
      lib: {
        entry: resolve(import.meta.dirname, root.entry),
        formats: ["cjs"],
        fileName: () => "main.js",
        cssFileName: "styles",
      },
      outDir: dirname(root.output),
      emptyOutDir: true,
      minify: false,
      target: MOBILE_FLOOR_TARGETS,
      copyPublicDir: false,
      rolldownOptions: {
        external,
        output: { strictExecutionOrder: true, codeSplitting: false },
      },
    },
    plugins: [
      floorSyntax(),
      floorApis({ ...ZOTLIT_FLOOR_APIS, floor: ZOTLIT_FLOOR }),
      ...rendererPlugins,
      embeddedWorker(webWorkerRoot(mode, undefined)),
      embeddedWorker(floorPieceRoot(mode)),
      embeddedWorker(citationRoot("citation-parse", citationRoots)),
      embeddedWorker(citationRoot("citation-engine", citationRoots)),
      embeddedWorker(attachmentStoreRoot(mode, undefined)),
      languagePacks({
        plugin: "zotlit",
        dir: MESSAGES_DIRECTORY,
        pack: undefined,
      }),
    ],
  };
});
