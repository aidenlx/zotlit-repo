import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { normalizePath } from "vite";

import { buildConstants } from "@zotlit/config/vitest";
import { obsidianSetupFile } from "@zotlit/obsidian-kit/vitest";

export const binaryAssets: Plugin = {
  name: "pdf-reader-binary-assets",
  config: () => ({ assetsInclude: ["**/*.bcmap", "**/*.pfb", "**/*.bin"] }),
};

const require = createRequire(resolve(import.meta.dirname, "../package.json"));

export const readerAlias: Record<string, string> = {
  "react/jsx-dev-runtime": require.resolve("preact/jsx-dev-runtime"),
  "react/jsx-runtime": require.resolve("preact/jsx-runtime"),
  react: require.resolve("preact/compat"),
};

export const obsidianStandIn: Record<string, string> = {
  obsidian: resolve(import.meta.dirname, "obsidian.ts"),
};

export function obsidianSetup(entry: string): Plugin {
  return {
    name: "pdf-reader-obsidian-setup",
    config: () => ({ define: buildConstants }),
    transform: (code, id) =>
      id === normalizePath(entry)
        ? `import ${JSON.stringify(obsidianSetupFile)};\n${code}`
        : null,
  };
}
