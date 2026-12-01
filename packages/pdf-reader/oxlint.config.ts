import { defineConfig } from "oxlint";

import baseConfig, {
  jsPlugin,
  nodeAllowed,
  datePattern,
  valibotPattern,
  itemQuerySchemaPaths,
  parentImportPattern,
  uniqueIdPaths,
} from "@zotlit/config/oxlint";

const hostAgnostic =
  "The reader core imports @zotlit/pdfjs and no other ZotLit package. Reach the host through ReaderHost (src/core/host.ts), and put the import in an adapter such as src/obsidian/.";

const coreImports = (allowed: string[]) => ({
  patterns: [
    parentImportPattern,
    datePattern,
    valibotPattern,
    {
      group: [
        "@zotlit/**",
        ...allowed.flatMap((name) => [`!${name}`, `!${name}/**`]),
      ],
      message: hostAgnostic,
    },
  ],
  paths: [...itemQuerySchemaPaths, ...uniqueIdPaths],
});

export default defineConfig({
  extends: [baseConfig],
  jsPlugins: [jsPlugin("oxlint-plugin-obsidian-css.ts")],
  overrides: [
    // Build scripts and test support run in Node.
    nodeAllowed(["build/**", "test/**"]),
    {
      // macOS Look Up needs the desktop app's Electron.
      files: ["src/obsidian/host.ts"],
      rules: { "zotlit-runtime/no-app-kind-branch": "off" },
    },
    {
      files: ["src/core/**/*.tsx"],
      rules: {
        "zotlit-css/no-obsidian-class": "error",
        "zotlit-css/no-setting-in-react": "error",
      },
    },
    {
      files: ["src/core/**"],
      rules: {
        "no-restricted-imports": ["error", coreImports(["@zotlit/pdfjs"])],
      },
    },
    {
      // Core tests run in Electron through the test launcher.
      files: ["src/core/**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          coreImports([
            "@zotlit/pdfjs",
            "@zotlit/scripts",
            "@zotlit/electron-renderer",
          ]),
        ],
      },
    },
  ],
});
