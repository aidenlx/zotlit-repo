import { join } from "node:path";
import type { DummyRuleMap, OxlintOverride } from "oxlint";

const jsPlugins = [
  "oxlint-plugin-effect-tests.ts",
  "oxlint-plugin-tests.ts",
].map((name) =>
  join(
    import.meta.dirname,
    import.meta.filename.endsWith(".ts") ? name : `${name.slice(0, -3)}.js`,
  ),
);

type Entry = string | [rule: string, options: object];

const on = (files: string[], ...rules: Entry[]): OxlintOverride => ({
  files,
  jsPlugins,
  rules: Object.fromEntries(
    rules.map((entry): [string, DummyRuleMap[string]] =>
      typeof entry === "string"
        ? [entry, "error"]
        : [entry[0], ["error", entry[1]]],
    ),
  ),
});

const TESTS = ["**/*.test.{ts,tsx}"];
const FIXTURES = ["**/__fixtures__/**", "**/__fixtures__.ts"];

/** Where each rule of the two test plugins runs. These entries are the only ones for a test rule, so a rule reports in every file of its globs; check-test-gates.ts compares every Oxlint config with them. */
export const testRules = {
  /** In every package. */
  base: [
    on(
      TESTS,
      "zotlit-effect-tests/no-effect-run-in-test",
      "zotlit-tests/no-markup-assertion",
    ),
    on(["**/*.{ts,tsx,mts}"], "zotlit-effect-tests/service-stub"),
    on(
      [...TESTS, ...FIXTURES],
      "zotlit-effect-tests/no-live-test",
      "zotlit-effect-tests/no-real-timer-in-effect-test",
      "zotlit-effect-tests/typed-fake",
    ),
    on(["**/*.bench.ts"], "zotlit-effect-tests/no-live-test"),
    on(
      ["**/*.test.{ts,tsx,mts,mjs,js}"],
      "zotlit-tests/no-mounted-view-test",
      "zotlit-tests/no-mutation-observer",
      "zotlit-tests/no-source-text",
      "zotlit-tests/no-internal-mock",
      "zotlit-tests/no-test-output",
      "zotlit-tests/no-fixed-wait",
    ),
    on(
      ["**/*.spec.{ts,tsx}", "**/*.e2e.ts", "**/*.browser-test.{ts,tsx}"],
      "zotlit-tests/no-fixed-wait",
    ),
    on(
      [
        "**/*.{test,spec}.{ts,tsx,mts,mjs,js}",
        "**/*.e2e.ts",
        "**/*.browser-test.{ts,tsx}",
        ...FIXTURES,
      ],
      "zotlit-tests/no-real-clock",
      "zotlit-tests/no-ui-surface-assertion",
    ),
    on(
      FIXTURES,
      "zotlit-tests/no-internal-mock",
      "zotlit-tests/no-mounted-view-test",
      "zotlit-tests/no-mutation-observer",
    ),
    on(
      ["**/*.{test,spec}.{ts,tsx}", "**/*.e2e.ts"],
      "zotlit-tests/no-class-assertion",
    ),
  ],
  /** In the packages that the bundles of the Obsidian plugins hold, and in the Companion. */
  effectPlugin: [
    on(
      ["**/*.{test,browser-test}.{ts,tsx}", ...FIXTURES],
      "zotlit-effect-tests/no-local-logger",
    ),
  ],
  /** In the packages that the bundles of the Obsidian plugins hold. */
  pluginCode: [
    on(["src/**/*.test.{ts,tsx}"], "zotlit-effect-tests/no-notice-mock"),
    on(
      [
        "src/**/*.test.{ts,tsx}",
        "src/**/__fixtures__.ts",
        "src/**/__fixtures__/**",
      ],
      ["zotlit-effect-tests/typed-fake", { stubService: true }],
    ),
  ],
  /** In the desktop and paired journeys and their helpers. */
  journeys: [
    on(
      ["packages/e2e/src/**/*.ts"],
      "zotlit-tests/no-eval-capture",
      "zotlit-tests/no-press-before-stands",
      "zotlit-tests/no-typed-arg-name",
      "zotlit-tests/no-poll-adapter",
      "zotlit-tests/no-poll-wrapper",
      "zotlit-tests/no-generated-poll-label",
      "zotlit-tests/no-string-transport",
      "zotlit-tests/no-raw-menu-item",
      "zotlit-tests/no-raw-window-focus",
    ),
  ],
};
