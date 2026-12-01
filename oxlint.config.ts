import { defineConfig } from "oxlint";

import baseConfig, {
  baseImports,
  datePattern,
  valibotPattern,
  nodeAllowed,
  withoutFileSystemAdapter,
} from "./packages/config/oxlint.base.ts";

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
    // The optional private video workbench, a nested clone with its own rules.
    "video/**",
  ],
  overrides: [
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
      files: ["packages/e2e/src/**/*.ts"],
      jsPlugins: ["./packages/config/oxlint-plugin-tests.ts"],
      rules: {
        "zotlit-tests/no-eval-capture": "error",
        "zotlit-tests/no-typed-arg-name": "error",
        "zotlit-tests/no-poll-adapter": "error",
        "zotlit-tests/no-poll-wrapper": "error",
        "zotlit-tests/no-generated-poll-label": "error",
        "zotlit-tests/no-string-transport": "error",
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
          withoutFileSystemAdapter(baseImports),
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
        "no-restricted-imports": [
          "error",
          { patterns: [datePattern, valibotPattern] },
        ],
      },
    },
  ],
});
