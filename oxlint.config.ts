import { defineConfig } from "oxlint";

import {
  envLists,
  secretAtSource,
  secretSinks,
} from "./packages/config/oxlint-secrets.ts";
import { testRules } from "./packages/config/oxlint-test-rules.ts";
import baseConfig, {
  baseImports,
  fileSystemAdapterPath,
  nodeAllowed,
  scriptImports,
} from "./packages/config/oxlint.repo.ts";
import { restrictImports } from "./packages/config/restrict-imports.ts";

export default defineConfig({
  extends: [baseConfig],
  options: { reportUnusedDisableDirectives: "deny" },
  ignorePatterns: [
    // Build output, caches and installed packages are not source.
    "**/dist/**",
    "**/dist-dev/**",
    "**/dist-mobile/**",
    "**/build/**",
    "**/.turbo/**",
    "**/.next/**",
    "**/node_modules/**",
    "**/coverage/**",
    "**/*.min.js",
    "pnpm-lock.yaml",
    // Agent skills and settings; most skills are upstream copies (skills-lock.json).
    ".agents/**",
    ".claude/**",
    // Probes and drafts, which git ignores.
    ".scratch/**",
    // Generated Fixture Vaults and the prebuilt plugin that they install.
    "tests/fixture-vault-*/**",
    "packages/scripts/lib/fixture/vault-plugins/**",
    // Lint test input that breaks the Effect rules on purpose.
    "packages/config/__fixtures__/effect-lint/**",
    // Upstream pdf.js types and the build of the pdf.js fork (provenance.json).
    "packages/pdfjs-dist/**",
    "packages/pdfjs/dist/**",
  ],
  overrides: [
    {
      files: [
        "packages/config/**",
        "packages/e2e/**",
        "packages/pdfjs/**",
        "packages/scripts/**",
        "packages/ui/**",
      ],
      rules: {
        // these packages hold no Effect program: their errors are thrown and caught as plain exceptions
        "effecttsgo/any-unknown-in-error-context": "off",
        "effecttsgo/effect-try-without-catch": "off",
        "effecttsgo/extends-native-error": "off",
        "effecttsgo/instance-of-schema": "off",
        "effecttsgo/prefer-schema-tagged-error": "off",
      },
    },
    {
      files: [
        "packages/scripts/lib/shell/templates/**",
        "packages/scripts/lib/shell/scanner-eslint.config.js",
      ],
      rules: {
        // the shell templates and the scanner config are plain JavaScript that generation copies into other files
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-return": "off",
        "typescript/no-unsafe-argument": "off",
      },
    },
    {
      // The shared UI components carry plugin classes and render into Obsidian.
      files: ["packages/ui/src/**/*.{ts,tsx}"],
      jsPlugins: [
        "./packages/config/oxlint-plugin-obsidian-css.ts",
        "./packages/config/oxlint-plugin-popout-windows.ts",
        "./packages/config/oxlint-plugin-design.ts",
        "./packages/config/oxlint-plugin-menu-sections.ts",
      ],
      rules: {
        "zotlit-css/no-ancestor-has-variant": "error",
        "zotlit-css/no-open-has-argument": "error",
        "zotlit-obsidian/no-html-popover": "error",
        "zotlit-design/tooltip-attrs": "error",
        "zotlit-design/container-name": "error",
      },
    },
    {
      // The startup probe evaluates its report script on purpose.
      files: ["packages/e2e/src/startup-probe.ts"],
      rules: { "no-eval": "off" },
    },
    // Lint config and plugins, e2e journeys, scripts and skills run in Node.
    nodeAllowed([
      "packages/config/*.ts",
      "packages/config/__fixtures__/**",
      "packages/e2e/**",
      "packages/scripts/**",
      "skills/**",
    ]),
    {
      // The e2e journeys and the Node scripts are not Effect programs; their Promise bridges and decodeSync calls run in Node.
      files: ["packages/e2e/**", "packages/scripts/**"],
      rules: {
        "effecttsgo/new-promise": "off",
        "effecttsgo/schema-sync": "off",
      },
    },
    {
      // The scripts that release hold its credentials. The `token` of desktop-slot.ts is a lock owner, not a secret.
      ...secretAtSource,
      files: ["packages/scripts/{scripts,lib/release,lib/shell}/**/*.ts"],
      rules: {
        "zotlit-boundaries/secret-sink": [
          "error",
          {
            use: ["packages/scripts/lib/release/credentials.ts"],
            ...secretSinks,
          },
        ],
        "zotlit-boundaries/secret-at-source": [
          "error",
          {
            use: ["packages/scripts/lib/release/credentials.ts"],
            ...envLists,
          },
        ],
      },
    },
    {
      // The skill scripts are Node CLIs and eval runners, not Effect programs; they wrap callback APIs in Promises.
      files: ["skills/**"],
      rules: { "effecttsgo/new-promise": "off" },
    },
    {
      // 542 of the 557 hits sit in the e2e journeys, which are not an Effect program; the arrows read the same with a block.
      files: ["packages/e2e/**"],
      rules: { "effecttsgo/unnecessary-arrow-block": "off" },
    },
    ...testRules.journeys,
    {
      // The journeys drive a test vault with secrets that the test makes.
      files: ["packages/e2e/src/**"],
      rules: {
        "zotlit-boundaries/secret-at-source": "off",
        "zotlit-boundaries/secret-sink": "off",
      },
    },
    {
      files: ["packages/e2e/src/**/*.ts"],
      rules: {
        "typescript/await-thenable": "error",
        "typescript/no-unnecessary-type-conversion": "error",
      },
    },
    {
      // e2e code drives desktop Obsidian, where the vault has a folder on disk.
      files: ["packages/e2e/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(baseImports, { allow: [fileSystemAdapterPath] }),
        ],
      },
    },
    {
      files: ["**/*.{test,spec}.{ts,tsx,js,jsx}"],
      plugins: ["vitest"],
      rules: {
        "typescript/no-floating-promises": "off",
      },
    },
    {
      files: ["scripts/**"],
      rules: {
        "no-restricted-imports": ["error", scriptImports],
      },
    },
  ],
});
