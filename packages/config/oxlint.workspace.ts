import { defineConfig } from "oxlint";

import { REPO_IGNORE_PATTERNS } from "./lint-ignores.ts";
import { testRules } from "./oxlint-test-rules.ts";
import baseConfig, {
  baseImports,
  fileSystemAdapterPath,
  jsPlugin,
  nodeAllowed,
  scriptImports,
  vitestDefineConfigPath,
} from "./oxlint.repo.ts";
import { restrictImports } from "./restrict-imports.ts";

export default defineConfig({
  extends: [baseConfig],
  options: { reportUnusedDisableDirectives: "deny" },
  ignorePatterns: REPO_IGNORE_PATTERNS,
  overrides: [
    {
      files: [
        "packages/config/**",
        "packages/e2e/**",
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
      files: ["packages/scripts/lib/shell/templates/**"],
      rules: {
        // the shell templates are plain JavaScript that generation copies into other files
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
        jsPlugin("oxlint-plugin-obsidian-css"),
        jsPlugin("oxlint-plugin-popout-windows"),
        jsPlugin("oxlint-plugin-design"),
        jsPlugin("oxlint-plugin-menu-sections"),
      ],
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
      // The skill scripts are Node CLIs and eval runners, not Effect programs; they wrap callback APIs in Promises.
      files: ["skills/**"],
      rules: { "effecttsgo/new-promise": "off" },
    },
    {
      // The e2e journeys are not an Effect program; the arrows read the same with a block.
      files: ["packages/e2e/**"],
      rules: { "effecttsgo/unnecessary-arrow-block": "off" },
    },
    ...testRules.journeys,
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
      files: [
        "packages/e2e/vitest{,.docs-walk,.ios-reader,.mobile}.config.ts",
        "packages/e2e/src/__fixtures__/setup-error/vitest.config.ts",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(baseImports, {
            allow: [vitestDefineConfigPath],
          }),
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
