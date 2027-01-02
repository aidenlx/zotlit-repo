import preact from "@preact/preset-vite";
import tailwindcss from "@tailwindcss/vite";
import { join, resolve } from "node:path";
import type { PluginOption } from "vite";

import { sqlPlugin } from "@zotlit/config/sql-module";
import pandocPack from "@zotlit/pandoc-pack/package.json" with { type: "json" };
import { effectEntry, effectEntryCheck } from "@zotlit/plugin-kernel/vite";
import { pack as core } from "@zotlit/resources/build";
import { parseDocsSiteUrl } from "@zotlit/scripts/docs-site-url";
import { PLUGIN_KERNEL, pluginPackages } from "@zotlit/scripts/plugin-packages";
import type { Runtime } from "@zotlit/scripts/runtime-table";
import { HOST_MODULES } from "@zotlit/scripts/shell/build";
import { packReleases } from "@zotlit/scripts/shell/pack-releases";

import packageJson from "../package.json" with { type: "json" };
import { acceptedBinaries } from "./accepted-binaries.ts";
import { contractIRAlias } from "./contract-ir.ts";
import { rendererSqlCheck } from "./renderer-sql-check.ts";

const packageRoot = resolve(import.meta.dirname, "..");

export const pluginCode = [
  resolve(packageRoot, "src"),
  resolve(packageRoot, "scripts"),
  ...pluginPackages(packageRoot)
    .filter(({ name }) => name !== PLUGIN_KERNEL)
    .map(({ root }) => join(root, "src")),
];

export interface PluginBuildOptions {
  readonly inlineScripts?: boolean;
  readonly webApiUrlOverride?: boolean;
  readonly cloudLine?: string | undefined;
}

const CLOUD_LINES = ["production", "beta", "development"];

export function pluginBuildBase(
  mode: string,
  runtime: Runtime,
  {
    webApiUrlOverride = false,
    cloudLine,
    inlineScripts,
  }: PluginBuildOptions = {},
) {
  const dev = mode === "development";
  return {
    resolve: {
      alias: {
        ...contractIRAlias,
        fflate: "fflate/browser",
      },
      conditions: [...runtime.conditions],
    },
    define: {
      __DEV__: JSON.stringify(mode === "development"),
      __WEB_API_URL_OVERRIDE__: JSON.stringify(
        mode === "development" || webApiUrlOverride,
      ),
      __CLOUD_LINE__: JSON.stringify(parseCloudLine(mode, cloudLine)),
      __CLOUD_FILES__: JSON.stringify(mode === "development"),
      __PLUGIN_ID__: JSON.stringify(packageJson.obsidian.id),
      __ANNOTATION_SUGGESTER_ENABLED__: JSON.stringify(
        process.env.ANNOTATION_SUGGESTER_ENABLED === "true",
      ),
      __DOCS_SITE_URL__: JSON.stringify(
        parseDocsSiteUrl(process.env.DOCS_SITE_URL),
      ),
      __ACCEPTED_BINARIES__: JSON.stringify(acceptedBinaries()),
      "process.env.NODE_ENV": JSON.stringify(mode),
    },
    external: HOST_MODULES,
    rendererPlugins: [
      packReleases(
        inlineScripts ? "inline" : dev ? "development" : "production",
        {
          core,
          pandoc: {
            version: pandocPack.version,
            main: new URL(
              "dist/main.js",
              import.meta.resolve("@zotlit/pandoc-pack/package.json"),
            ),
          },
        },
      ),
      sqlPlugin(),
      effectEntry("renderer", { scopes: pluginCode }),
      effectEntryCheck("renderer"),
      rendererSqlCheck(packageRoot),
      preact(),
      tailwindcss(),
    ] satisfies PluginOption[],
  };
}

function parseCloudLine(
  mode: string,
  value: string | undefined,
): string | null {
  if (!value) return mode === "development" ? "beta" : null;
  if (!CLOUD_LINES.includes(value)) {
    throw new Error(
      `ZOTLIT_CLOUD_LINE must be one of ${CLOUD_LINES.join(", ")}, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}
