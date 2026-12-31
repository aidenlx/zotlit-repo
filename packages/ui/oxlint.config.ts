import { join } from "node:path";
import { defineConfig } from "oxlint";

import {
  hostFreeCode,
  hostFreeImports,
  jsPlugin,
  nodeAllowed,
  nonEffectConfig,
  uniqueIdPaths,
} from "@zotlit/config/oxlint";
import { headlessWriting } from "@zotlit/config/oxlint-package-writing";
import { restrictImports } from "@zotlit/config/restrict-imports";

const headlessImports = restrictImports(hostFreeImports, {
  add: [
    {
      group: ["obsidian", "@zotlit/**"],
      message:
        "A part of @zotlit/ui runs in each plugin and in no host: it imports no Obsidian API and no other ZotLit package. Take what the host does as a prop, and keep the host code in the plugin.",
    },
    {
      group: ["preact", "preact/**"],
      message:
        "Import from react. The build of ZotLit Reader puts Preact in its place.",
    },
    {
      group: ["class-variance-authority", "clsx", "tailwind-merge"],
      message:
        "A part has no class to join: take className from its props and pass it on. The skin of each plugin joins the classes.",
    },
  ],
});

const TESTS = ["src/**/*.test.{ts,tsx}"];

export default defineConfig({
  extends: [nonEffectConfig],
  settings: { zotlit: headlessWriting },
  jsPlugins: [
    jsPlugin("oxlint-plugin-obsidian-css"),
    jsPlugin("oxlint-plugin-popout-windows"),
    jsPlugin("oxlint-plugin-design"),
    join(import.meta.dirname, "lint/oxlint-plugin.ts"),
  ],
  overrides: [
    nodeAllowed(["lint/**"]),
    hostFreeCode(["src/**"]),
    {
      // The rule reads a call of the wrapper of arkregex, which a part cannot import.
      files: ["src/**"],
      rules: { "zotlit-regex/as-source": "off" },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      rules: {
        "zotlit-css/no-ancestor-has-variant": "error",
        "zotlit-css/no-open-has-argument": "error",
        "zotlit-css/no-raw-inset": "error",
        "zotlit-obsidian/no-cross-window-instanceof": "error",
        "zotlit-obsidian/no-html-popover": "error",
        "zotlit-design/tooltip-attrs": "error",
        "zotlit-design/container-name": "error",
      },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      excludeFiles: TESTS,
      rules: {
        "no-restricted-imports": ["error", headlessImports],
        "zotlit-ui/no-class": "error",
      },
    },
    {
      files: ["src/use-unique-id.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(headlessImports, { allow: uniqueIdPaths }),
        ],
      },
    },
    {
      files: ["src/ime.ts", "src/ime.test.ts"],
      rules: {
        "zotlit-keyboard/no-key-event-property": "off",
        "typescript/no-deprecated": "off",
      },
    },
  ],
});
