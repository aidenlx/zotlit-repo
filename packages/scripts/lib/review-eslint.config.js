import json from "@eslint/json";
import obsidianmd from "eslint-plugin-obsidianmd";
import { globalIgnores } from "eslint/config";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import tseslint from "typescript-eslint";

import { getWorkspaceRoot } from "./package-roots.ts";
import { reviewedPluginPackages } from "./plugin-packages.ts";
import { reviewedPlugin, SCANNER_IGNORES } from "./scanner-eslint.ts";

const workspace = await getWorkspaceRoot(import.meta.dirname);
const plugin = reviewedPlugin();
const pkg = JSON.parse(
  readFileSync(join(workspace, plugin.app, "package.json"), "utf8"),
);

function toWarns(config) {
  if (!config.rules) return config;
  const rules = Object.entries(config.rules).map(([key, value]) => {
    if (key.startsWith("eslint-comments/")) return [key, value];
    if (value === "error" || value === 2) return [key, "warn"];
    if (Array.isArray(value) && (value[0] === "error" || value[0] === 2))
      return [key, ["warn", ...value.slice(1)]];
    return [key, value];
  });
  return { ...config, rules: Object.fromEntries(rules) };
}

const DEVELOPMENT_ONLY_SOURCES = [
  "apps/obsidian/src/obsidian/replica-benchmark/**",
];
const CLIPBOARD_HTML_SOURCES = [
  "packages/citations/src/obsidian/references/copied-bibliography.ts",
];

const PLUGIN_SOURCES = [
  `${plugin.app}/src`,
  ...reviewedPluginPackages(join(workspace, plugin.app)).map(
    ({ root }) => `${relative(workspace, root)}/src`,
  ),
];

const app = join(workspace, plugin.app);
const include = PLUGIN_SOURCES.map((source) =>
  relative(app, join(workspace, source)),
);
const project = ts.parseJsonConfigFileContent(
  {
    extends: "./tsconfig.app.json",
    include,
    exclude: include.flatMap((dir) => [
      `${dir}/**/*.test.ts`,
      `${dir}/**/*.test.tsx`,
    ]),
  },
  ts.sys,
  app,
);
if (project.errors.length > 0) {
  throw new Error(
    ts.formatDiagnostics(project.errors, {
      getCanonicalFileName: (file) => file,
      getCurrentDirectory: () => app,
      getNewLine: () => ts.sys.newLine,
    }),
  );
}

export default [
  {
    // Review only the plugin sources: ignore all, then unignore each source and its parents.
    ignores: [
      "**/*",
      "!apps/",
      "!packages/",
      ...PLUGIN_SOURCES.flatMap((source) => [
        `!${source.split("/").slice(0, 2).join("/")}/`,
        `!${source}/`,
        `!${source}/**`,
      ]),
      "!manifest.json",
    ],
  },

  {
    files: PLUGIN_SOURCES.map((source) => `${source}/**/*.{ts,tsx}`),
    languageOptions: {
      parserOptions: {
        programs: [ts.createProgram(project.fileNames, project.options)],
        tsconfigRootDir: workspace,
      },
    },
  },

  ...obsidianmd.configs.recommended.map(toWarns),

  {
    // The same linter options as the scanner.
    linterOptions: {
      noInlineConfig: false,
      reportUnusedDisableDirectives: "off",
      reportUnusedInlineConfigs: "off",
    },
  },

  {
    files: ["**/*.{ts,cts,mts,tsx,js,cjs,mjs,jsx}"],
    rules: {
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-unsanitized/method": "error",
      "no-unsanitized/property": "error",
      "obsidianmd/regex-lookbehind": [
        "error",
        { isDesktopOnly: pkg.obsidian.isDesktopOnly },
      ],
      "obsidianmd/no-forbidden-elements": "error",

      // The scanner turns these rules off.
      "no-undef": "off",
      "import/no-unresolved": "off",

      // The scanner turns these off; the manifest.json block runs validate-manifest.
      "obsidianmd/validate-manifest": "off",
      "obsidianmd/validate-license": "off",
    },
  },

  {
    files: ["**/*.{ts,tsx,js,jsx}"],
    plugins: { "@typescript-eslint": tseslint.plugin, obsidianmd },
    rules: {
      // The scanner turns these rules off.
      "obsidianmd/ui/sentence-case": "off",
      "obsidianmd/ui/sentence-case-json": "off",
      "obsidianmd/ui/sentence-case-locale-module": "off",

      "eslint-comments/require-description": "error",

      "obsidianmd/settings-tab/no-manual-html-headings": "error",
      "obsidianmd/settings-tab/no-problematic-settings-headings": [
        "error",
        { pluginName: pkg.obsidian.name },
      ],
      "obsidianmd/sample-names": "error",
      "obsidianmd/no-sample-code": "error",
      "obsidianmd/platform": "error",
      "obsidianmd/no-plugin-as-component": "error",
      "obsidianmd/detach-leaves": "error",
      "obsidianmd/no-static-styles-assignment": "error",
      "obsidianmd/no-view-references-in-plugin": "error",
      "obsidianmd/no-unsupported-api": [
        "error",
        { minAppVersion: pkg.obsidian.minAppVersion },
      ],
    },
  },

  {
    // Clipboard HTML carries no stylesheet, so the bibliography styles inline.
    files: CLIPBOARD_HTML_SOURCES,
    rules: { "obsidianmd/no-static-styles-assignment": "off" },
  },

  // The scanner skips these paths.
  globalIgnores(SCANNER_IGNORES),
  // main.js never holds development-only code.
  globalIgnores(DEVELOPMENT_ONLY_SOURCES),

  // The publish step ships a generated shell, so test-only files never reach the scanner.
  globalIgnores([
    "**/__fixtures__/**",
    "**/__fixtures__.ts",
    "**/*.browser-test.*",
    "**/*.bench.*",
  ]),

  {
    files: ["manifest.json"],
    language: "json/json",
    plugins: { json, obsidianmd },
    rules: { "obsidianmd/validate-manifest": "error" },
  },
];
