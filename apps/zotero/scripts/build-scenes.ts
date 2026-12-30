#!/usr/bin/env node
import { build } from "vite";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { resolveEnv, zoteroSandboxConfig } from "./vite-zotero-plugin.ts";

await yargs(hideBin(process.argv))
  .command(
    "$0 <app> <out>",
    "Bundle the scenes of the settings pane (src/prefs/pane/scenes.tsx) for pnpm ui-diff --target zotero",
    (y) =>
      y
        .positional("app", {
          type: "string",
          demandOption: true,
          describe: "the apps/zotero folder whose scenes and components to use",
        })
        .positional("out", {
          type: "string",
          demandOption: true,
          describe: "the folder that gets scenes.js",
        }),
    async ({ app, out }) => {
      const config = zoteroSandboxConfig(app, resolveEnv("development"), {
        entry: "src/prefs/pane/scenes.tsx",
        iifeName: "zotlitPaneScenes",
        fileName: "scenes.js",
        exports: [],
      });
      await build({
        ...config,
        logLevel: "warn",
        build: { ...config.build, outDir: out },
      });
    },
  )
  .strict()
  .version(false)
  .parseAsync();
