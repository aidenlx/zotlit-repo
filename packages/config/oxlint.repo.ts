import { defineConfig } from "oxlint";

import baseConfig, {
  jsPlugin,
  nonEffectConfig as generalNonEffectConfig,
  testSupportFiles,
} from "./oxlint.base.ts";

export * from "./oxlint.base.ts";

/** The modules that read Obsidian's private embedRegistry and replaceCode, each with a fallback for a missing member (ADR 0068). */
const guardedPrivateMemberModules = [
  "**/packages/query-views/src/obsidian/query-view/obsidian-private/embed-registry.ts",
  "**/packages/query-views/src/obsidian/query-view/block-write.ts",
  "**/packages/pdf-reader/src/obsidian/takeover.ts",
  // They declare the members, name them for the rule, or stand in for them in a test.
  "**/packages/obsidian-kit/src/typings/obsidian-ex.d.ts",
  "**/packages/config/oxlint-plugin-private-api.ts",
  "**/packages/pdf-reader/test/**",
];

const repoLayer = defineConfig({
  jsPlugins: [
    jsPlugin("oxlint-plugin-build.ts"),
    jsPlugin("oxlint-plugin-db.ts"),
    jsPlugin("oxlint-plugin-popout-windows.ts"),
  ],
  rules: {
    "zotlit-build/no-undeclared-env": "error",
    "zotlit-build/no-app-path": "error",
    "zotlit-db/account-user-id": "error",
    "zotlit-obsidian/no-obsidian-global-at-load": "error",
    "zotlit-obsidian/no-obsidian-sleep": "error",
  },
  overrides: [
    {
      files: [
        "**/shell/templates/scripts/build.mjs",
        "**/scripts/lib/shell/embedded-worker.ts",
      ],
      rules: { "zotlit-build/strict-execution-order": "error" },
    },
    {
      // Each API that one module owns: the rule names its owners.
      files: ["**/*.{ts,tsx,mts}"],
      excludeFiles: testSupportFiles,
      jsPlugins: [jsPlugin("oxlint-plugin-owners.ts")],
      rules: {
        "zotlit-owners/file-menu": "error",
        "zotlit-owners/library-log-sink": "error",
        "zotlit-owners/cloud-contract-client": "error",
      },
    },
    {
      // An Obsidian update can change or remove these private members, so the guarded modules alone read them and a fix knows where to look. A test or its host stands in for them.
      files: ["**/*.{ts,tsx,mts}"],
      excludeFiles: testSupportFiles,
      jsPlugins: [jsPlugin("oxlint-plugin-private-api.ts")],
      rules: {
        "zotlit-private/guarded-member": [
          "error",
          { modules: guardedPrivateMemberModules },
        ],
      },
    },
  ],
});

export default defineConfig({ extends: [baseConfig, repoLayer] });

export const nonEffectConfig = defineConfig({
  extends: [generalNonEffectConfig, repoLayer],
});
