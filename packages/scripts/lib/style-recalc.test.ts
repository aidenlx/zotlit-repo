import { describe, expect, it } from "vitest";

import {
  RECALC_CASES,
  recalcFailures,
  RECALC_RATIO_LIMIT,
} from "./style-recalc.ts";

const sheet = (name: string, onMs: number) => ({ name, offMs: 1.5, onMs });

describe("recalcFailures", () => {
  it("passes sheets under the limit while the control rule is above it", () => {
    expect(
      recalcFailures(
        [sheet("apps/obsidian/dist/styles.css", 1.7)],
        sheet("control", 24),
      ),
    ).toEqual([]);
  });

  it("names the slow sheet and its ratio", () => {
    expect(
      recalcFailures(
        [
          sheet("apps/obsidian/dist/styles.css", 24.3),
          sheet("apps/reader/dist/styles.css", 1.6),
        ],
        sheet("control", 24),
      ),
    ).toEqual([
      `apps/obsidian/dist/styles.css makes the style recalculation after one .callout insert 16.2 times as slow as with the sheet off (24.30 ms against 1.50 ms, limit ${RECALC_RATIO_LIMIT}): one of its ":has()" selectors makes Chromium recalculate elements outside ZotLit's DOM (policies/has-selectors.md).`,
    ]);
  });

  it("fails a measure whose control rule shows no cost", () => {
    expect(recalcFailures([], sheet("control", 1.6))).toEqual([
      `control, a known costly selector, measures 1.07 times the time with no sheet after one .callout insert (limit ${RECALC_RATIO_LIMIT}), so this measure cannot see a costly selector and proves nothing about the shipped sheets.`,
    ]);
  });

  it("names the insert of the case in each failure", () => {
    const [, plain] = RECALC_CASES;
    expect(
      recalcFailures(
        [sheet("apps/reader/dist/styles.css", 26.3)],
        sheet("control", 24),
        plain.what,
      ),
    ).toEqual([
      expect.stringContaining(
        "apps/reader/dist/styles.css makes the style recalculation after one insert of a plain element 17.5 times as slow",
      ),
    ]);
  });
});
