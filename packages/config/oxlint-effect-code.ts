import { join } from "node:path";
import type { DummyRuleMap, OxlintOverride } from "oxlint";

import { testRules } from "./oxlint-test-rules.ts";

export const effectPluginJsPlugins: string[] = [
  "oxlint-plugin-services.ts",
  "oxlint-plugin-logging.ts",
  "oxlint-plugin-effect-style.ts",
].map((name) => join(import.meta.dirname, name));

/** The Effect rules of every plugin that ZotLit ships, in Obsidian or in Zotero. A rule that needs Obsidian, or a library or helper that only the Obsidian packages have, is in oxlint-plugin-code.ts. */
export const effectPluginRules: DummyRuleMap = {
  "effecttsgo/global-console": "error",
  "effecttsgo/global-console-in-effect": "error",
  "zotlit-services/service-tag-id": "error",
  "zotlit-services/no-hand-subscribe": "error",
  "zotlit-effect-style/no-tacit": "error",
};

export const pluginTestFiles = [
  "**/*.test.{ts,tsx}",
  "**/*.bench.ts",
  "**/*.browser-test.ts",
  "**/__fixtures__/**",
  "**/__fixtures__.ts",
];

export function effectPluginOverrides({
  services = ["src/services/**"],
}: {
  services?: string[];
} = {}): OxlintOverride[] {
  return [
    {
      files: ["src/**"],
      rules: { "zotlit-services/worker-rpc": "error" },
    },
    {
      files: ["src/**"],
      rules: { "zotlit-logging/effect-logging-only": "error" },
    },
    {
      files: ["src/**"],
      excludeFiles: ["src/**/*.test.{ts,tsx}"],
      rules: { "zotlit-errors/no-message-match": "error" },
    },
    ...testRules.effectPlugin,
    {
      files: ["src/**"],
      excludeFiles: ["**/*.test.{ts,tsx}"],
      rules: {
        "zotlit-services/interrupt-predicate": "error",
        "zotlit-services/join-forked": "error",
      },
    },
    {
      files: ["src/**"],
      excludeFiles: [
        "**/*.test.{ts,tsx}",
        "**/__fixtures__/**",
        "**/__fixtures__.ts",
        "**/__mocks__/**",
      ],
      rules: {
        "zotlit-services/layer-name": "error",
        "zotlit-services/no-signal-in-effect-api": "error",
        "zotlit-services/service-method-span": "error",
      },
    },
    {
      // A test double needs no span; Effect.fn spans matter in plugin code.
      files: pluginTestFiles,
      rules: { "effecttsgo/effect-fn-opportunity": "off" },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      // Tests, test support and benchmarks hold no plugin runtime.
      excludeFiles: [
        "**/*.test.ts",
        "**/*.test.tsx",
        "**/*.browser-test.ts",
        "**/__fixtures__/**",
        "**/__fixtures__.ts",
        "**/__mocks__/**",
        "**/*.bench.ts",
      ],
      rules: { "zotlit-services/no-default-runtime": "error" },
    },
    {
      files: services,
      excludeFiles: [
        "**/*.test.{ts,tsx}",
        "**/*.browser-test.ts",
        "**/__fixtures__/**",
        "**/__fixtures__.ts",
      ],
      rules: { "zotlit-services/scoped-runner": "error" },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      excludeFiles: [
        "**/*.test.ts",
        "**/*.test.tsx",
        "**/*.browser-test.ts",
        "**/__fixtures__/**",
        "**/__fixtures__.ts",
        "**/__mocks__/**",
        // Benchmarks measure wall time on purpose.
        "**/*.bench.ts",
      ],
      rules: { "zotlit-services/clock-time": "error" },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      rules: { "zotlit-services/temporal-in-effect": "error" },
    },
  ];
}
