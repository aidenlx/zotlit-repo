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

import type { ClockBaseline } from "./oxlint-plugin-tests.ts";

const TESTS = ["**/*.test.{ts,tsx}"];
const FIXTURES = ["**/__fixtures__/**", "**/__fixtures__.ts"];

/** The test files of ZotLit Repo that read a real clock, with the count of their reads. A count may only go down: no-real-clock fails a file with more reads and a file with fewer. */
export const realClockBaseline: ClockBaseline = {
  "apps/cloud-replica/src/__fixtures__/library.ts": 2,
  "apps/cloud-replica/src/__fixtures__/worker.ts": 1,
  "apps/cloud-replica/src/continued-sync.test.ts": 6,
  "apps/cloud-replica/src/interleaving.test.ts": 4,
  "apps/cloud-replica/src/query-budget.test.ts": 3,
  "apps/cloud-replica/src/query-regexp.test.ts": 6,
  "apps/obsidian/scripts/__fixtures__/search-pass/host.ts": 1,
  "apps/obsidian/scripts/__fixtures__/search-pass/pass.ts": 6,
  "packages/annotations/src/core/excerpt-image/encode.browser-test.ts": 4,
  "packages/annotations/src/core/excerpt-image/queue-chromium.browser-test.ts": 8,
  "packages/citations/src/worker/citation-index/scan-note-scaling.test.ts": 2,
  "packages/drizzle-sqlite-wasm/src/__fixtures__/workerd/worker.ts": 2,
  "packages/e2e/src/account.e2e.ts": 1,
  "packages/e2e/src/annotations.e2e.ts": 2,
  "packages/e2e/src/citation-index.e2e.ts": 17,
  "packages/e2e/src/library-view-long-list.e2e.ts": 6,
  "packages/e2e/src/library-view-navigation.e2e.ts": 9,
  "packages/e2e/src/library-view.e2e.ts": 2,
  "packages/e2e/src/online-library-sync.e2e.ts": 4,
  "packages/e2e/src/query-cli.e2e.ts": 9,
  "packages/e2e/src/query-view.e2e.ts": 6,
  "packages/e2e/src/walkthrough.e2e.ts": 1,
  "packages/item-query/src/cost-search.test.ts": 1,
  "packages/item-query/src/linear-regexp.test.ts": 2,
  "packages/item-query/src/query-stop.test.ts": 4,
  "packages/pdf-reader/src/core/chrome/chrome.browser-test.ts": 2,
  "packages/pdf-reader/src/core/document/lifetime.browser-test.ts": 2,
  "packages/pdf-reader/src/core/engine/open-timeline.browser-test.ts": 10,
  "packages/pdf-reader/src/core/find/find.browser-test.ts": 2,
  "packages/pdf-reader/src/core/menus/menus.browser-test.ts": 2,
  "packages/pdf-reader/src/core/styles/styles.browser-test.ts": 2,
  "packages/pdf-reader/src/core/viewer/viewer.browser-test.ts": 2,
  "packages/pdf-reader/src/obsidian/legacy-text.browser-test.ts": 2,
  "packages/plugin-services/src/__fixtures__/query-test-clock.ts": 1,
  "packages/plugin-services/src/worker/attachment-file/attachment-store-opfs.browser-test.ts": 4,
  "packages/scripts/lib/android-emulator.test.ts": 1,
  "packages/scripts/lib/device-slot.test.ts": 3,
  "packages/scripts/lib/memory-gate.test.ts": 2,
  "packages/scripts/lib/memory-guard.test.ts": 1,
  "packages/scripts/lib/memory-host.test.ts": 1,
  "packages/scripts/lib/shell/__fixtures__/floor-global-worker.ts": 1,
  "packages/scripts/lib/slot-run.test.ts": 2,
  "packages/templates/src/pandoc-citation-scaling.test.ts": 2,
  "packages/web-library/src/__fixtures__/harness.ts": 2,
  "packages/web-library/src/__fixtures__/workload-cases.ts": 2,
  "packages/zotero-reads/src/desktop/clone-measure.test.ts": 2,
  "packages/zotero-reads/src/desktop/source-detection.test.ts": 3,
  "skills/zotlit-query/evals/prepare.test.mjs": 1,
};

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
      ["**/*.e2e.ts", "**/*.browser-test.{ts,tsx}"],
      "zotlit-tests/no-fixed-wait",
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
  /** In the packages that the plugin bundles hold. */
  pluginCode: [
    on(["src/**/*.test.{ts,tsx}"], "zotlit-effect-tests/no-notice-mock"),
    on(
      ["**/*.{test,browser-test}.{ts,tsx}", ...FIXTURES],
      "zotlit-effect-tests/no-local-logger",
    ),
    on(
      [
        "src/**/*.test.{ts,tsx}",
        "src/**/__fixtures__.ts",
        "src/**/__fixtures__/**",
      ],
      ["zotlit-effect-tests/typed-fake", { stubService: true }],
    ),
  ],
  /** In each config of ZotLit Repo, through oxlint.repo.ts: the baseline holds only its files. */
  repo: [
    on(
      [
        "**/*.{test,spec}.{ts,tsx,mts,mjs,js}",
        "**/*.e2e.ts",
        "**/*.browser-test.{ts,tsx}",
        ...FIXTURES,
      ],
      ["zotlit-tests/no-real-clock", { baseline: realClockBaseline }],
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
