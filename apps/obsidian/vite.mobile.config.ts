import { dirname, resolve } from "node:path";
import { defineConfig } from "vite";

import { MOBILE_HOST_BUNDLE } from "@zotlit/scripts/shell/plugins";

import { pluginBuildBase, pluginCode } from "./scripts/build-base.ts";
import { embeddedWorker } from "./scripts/embedded-worker.ts";
import { floorSyntax } from "./scripts/floor-syntax.ts";
import { MOBILE_FLOOR_TARGETS } from "./scripts/floor-targets.ts";
import { citationParseRoot, webWorkerRoots } from "./scripts/web-worker.ts";

export default defineConfig(({ mode }) => {
  const {
    resolve: resolveConfig,
    define,
    external,
    rendererPlugins,
  } = pluginBuildBase(mode, MOBILE_HOST_BUNDLE.runtime);

  return {
    resolve: resolveConfig,
    define,
    build: {
      reportCompressedSize: false,
      lib: {
        entry: resolve(import.meta.dirname, "src/obsidian/mobile/body.ts"),
        formats: ["cjs"],
        fileName: () => "main.js",
        cssFileName: "styles",
      },
      outDir: dirname(MOBILE_HOST_BUNDLE.file),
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
    ],
  };
});
