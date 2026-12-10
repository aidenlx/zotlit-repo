import { dirname, resolve } from "node:path";
import { defineConfig } from "vite";

import { embeddedWorker } from "@zotlit/scripts/shell/embedded-worker";
import { floorSyntax } from "@zotlit/scripts/shell/floor-syntax";
import { BUILT_ROOTS } from "@zotlit/scripts/shell/plugins";

import { pluginBuildBase, pluginCode } from "./scripts/build-base.ts";
import { MOBILE_FLOOR_TARGETS } from "./scripts/floor-targets.ts";
import {
  attachmentStoreRoot,
  citationParseRoot,
  webWorkerRoots,
} from "./scripts/web-worker.ts";

const root = BUILT_ROOTS.mobileHost;

export default defineConfig(({ mode }) => {
  const {
    resolve: resolveConfig,
    define,
    external,
    rendererPlugins,
  } = pluginBuildBase(mode, root.runtime);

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
      ...rendererPlugins,
      ...webWorkerRoots(mode).map(embeddedWorker),
      embeddedWorker(
        citationParseRoot(mode, {
          define,
          resolve: resolveConfig,
          scopes: pluginCode,
        }),
      ),
      embeddedWorker(attachmentStoreRoot(mode)),
    ],
  };
});
