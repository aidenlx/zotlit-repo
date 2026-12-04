import { defineConfig } from "oxfmt";

export default defineConfig({
  printWidth: 80,
  tabWidth: 2,
  useTabs: false,
  endOfLine: "lf",
  semi: true,
  singleQuote: false,
  jsxSingleQuote: false,
  quoteProps: "as-needed",
  trailingComma: "all",
  arrowParens: "always",
  bracketSpacing: true,
  bracketSameLine: false,
  ignorePatterns: [
    // Build output, caches and installed packages are not source.
    "**/dist/**",
    "**/build/**",
    "**/.turbo/**",
    "**/node_modules/**",
    "**/coverage/**",
    "**/*.min.js",
    // Test input and snapshots stay as written.
    "**/__fixtures__/**",
    "**/__snapshots__/**",
    // pnpm writes the lockfile.
    "pnpm-lock.yaml",
    // Agent skills, most of them upstream copies (skills-lock.json).
    ".agents/**",
  ],
  overrides: [
    {
      // Code blocks in Markdown quote source and output as written.
      files: ["**/*.md"],
      options: { embeddedLanguageFormatting: "off" },
    },
  ],
  sortImports: {
    newlinesBetween: true,
    customGroups: [
      {
        groupName: "zotlit-packages",
        elementNamePattern: ["@zotlit/**"],
      },
    ],
    groups: [
      ["type-import", "value-builtin", "value-external"],
      "zotlit-packages",
      [
        "type-parent",
        "type-sibling",
        "type-index",
        "value-parent",
        "value-sibling",
        "value-index",
      ],
      "unknown",
    ],
  },
});
