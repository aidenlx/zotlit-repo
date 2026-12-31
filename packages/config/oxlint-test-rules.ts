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
const WORKFLOW_JOURNEYS = ["**/e2e/src/*.e2e.ts", "**/*.mobile.e2e.ts"];
const FIXTURES = ["**/__fixtures__/**", "**/__fixtures__.ts"];
const TRIALS = ["**/*.browser.ts"];

const outsideTrials = (override: OxlintOverride): OxlintOverride => ({
  ...override,
  excludeFiles: TRIALS,
});

export const HELD_REPORTS = {
  "zotlit-tests/no-mounted-view-test": {
    "packages/library-view/src/obsidian/library/search-answer.test.ts": 1,
    "packages/library-view/src/obsidian/library/view.test.ts": 1,
    "packages/query-views/src/desktop/annot-view/view.test.ts": 1,
  },
  "zotlit-tests/no-mutation-observer": {},
  "zotlit-tests/no-fixed-wait": {
    "packages/e2e/src/mobile/query-block.mobile.e2e.ts": 2,
  },
  "zotlit-tests/no-real-clock": {
    "packages/e2e/src/mobile/open-attachment.mobile.e2e.ts": 2,
  },
  "zotlit-tests/no-ui-surface-assertion": {
    "packages/e2e/src/mobile/account.mobile.e2e.ts": 5,
    "packages/e2e/src/mobile/library-view.mobile.e2e.ts": 8,
    "packages/e2e/src/mobile/open-attachment.mobile.e2e.ts": 15,
    "packages/e2e/src/mobile/query-block.mobile.e2e.ts": 9,
    "packages/e2e/src/mobile/search-view.mobile.e2e.ts": 5,
  },
} satisfies Record<string, Record<string, number>>;

const holding = (rule: keyof typeof HELD_REPORTS): Entry => [
  rule,
  { held: HELD_REPORTS[rule] },
];

/** Where each rule of the two test plugins runs. These entries are the only ones for a test rule, so a rule reads every file of its globs, and HELD_REPORTS counts the reports that a file may keep; check-test-gates.ts compares every Oxlint config with them. */
export const testRules = {
  /** In every package. */
  base: [
    on(
      TESTS,
      "zotlit-effect-tests/no-effect-run-in-test",
      "zotlit-tests/no-markup-assertion",
    ),
    on(["**/*.{ts,tsx,mts}"], "zotlit-effect-tests/service-stub"),
    outsideTrials(
      on(
        [...TESTS, ...FIXTURES],
        "zotlit-effect-tests/no-live-test",
        "zotlit-effect-tests/no-real-timer-in-effect-test",
        "zotlit-effect-tests/typed-fake",
      ),
    ),
    on(["**/*.bench.ts"], "zotlit-effect-tests/no-live-test"),
    on(
      ["**/*.test.{ts,tsx,mts,mjs,js}"],
      holding("zotlit-tests/no-mounted-view-test"),
      holding("zotlit-tests/no-mutation-observer"),
      "zotlit-tests/no-source-text",
      "zotlit-tests/no-internal-mock",
      "zotlit-tests/no-test-output",
      holding("zotlit-tests/no-fixed-wait"),
    ),
    on(
      ["**/*.spec.{ts,tsx}", ...WORKFLOW_JOURNEYS, ...TRIALS],
      holding("zotlit-tests/no-fixed-wait"),
    ),
    on(TRIALS, holding("zotlit-tests/no-mutation-observer")),
    on(
      [
        "**/*.{test,spec}.{ts,tsx,mts,mjs,js}",
        ...WORKFLOW_JOURNEYS,
        ...FIXTURES,
      ],
      holding("zotlit-tests/no-real-clock"),
      holding("zotlit-tests/no-ui-surface-assertion"),
    ),
    outsideTrials(
      on(
        FIXTURES,
        "zotlit-tests/no-internal-mock",
        holding("zotlit-tests/no-mounted-view-test"),
        holding("zotlit-tests/no-mutation-observer"),
      ),
    ),
    on(
      ["**/*.{test,spec}.{ts,tsx}", ...WORKFLOW_JOURNEYS],
      "zotlit-tests/no-class-assertion",
    ),
  ],
  /** In the packages that the bundles of the Obsidian plugins hold, and in the Companion. */
  effectPlugin: [
    on([...TESTS, ...FIXTURES], "zotlit-effect-tests/no-local-logger"),
  ],
  /** In the packages that the bundles of the Obsidian plugins hold. */
  pluginCode: [
    on(["src/**/*.test.{ts,tsx}"], "zotlit-effect-tests/no-notice-mock"),
    outsideTrials(
      on(
        [
          "src/**/*.test.{ts,tsx}",
          "src/**/__fixtures__.ts",
          "src/**/__fixtures__/**",
        ],
        ["zotlit-effect-tests/typed-fake", { stubService: true }],
      ),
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
