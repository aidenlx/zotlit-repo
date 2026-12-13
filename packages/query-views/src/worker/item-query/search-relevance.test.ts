import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { ITEMS } from "@zotlit/item-query";

import {
  answeredRows,
  FIXTURE_LIBRARY,
  indexedKeyOf,
  openSearchDatabase,
  searchReads,
} from "#__fixtures__/item-query/search-scenario.ts";

/**
 * Five searches on Items of the search scenario, each with the order of its rows by relevance and
 * the hit that placed each row: an item record before an annotation before an abstract, then the
 * score, then the key. .scratch/relevance-searches.md of the PR worktree shows the matched texts.
 */
const SEARCHES: readonly {
  readonly search: string;
  readonly rows: readonly (readonly [row: string, hit: string])[];
}[] = [
  {
    search: "sampling",
    rows: [
      ["CHP2YEAR", "item CHP2YEAR"],
      ["ART2FULL", "annotation ANN2HGHT"],
      ["BK2MNTH2", "abstract BK2MNTH2"],
    ],
  },
  {
    search: '"literature review"',
    rows: [
      ["ART2FULL", "item ART2FULL"],
      ["ART2FULLg4815", "annotation ANN2GRUP"],
      ["CNF2TEXT", "abstract CNF2TEXT"],
    ],
  },
  {
    search: "metho",
    rows: [
      ["GRP2BK22g4815", "item GRP2BK22"],
      ["BK2MNTH2", "item BK2MNTH2"],
      ["CHP2YEAR", "item CHP2YEAR"],
      ["ART2FULL", "annotation ANN2UNDR"],
      ["ALS2CNFL", "abstract ALS2CNFL"],
    ],
  },
  {
    search: "研究方法",
    rows: [
      ["ART2FULL", "annotation ANL2TEXT"],
      ["ART2FULLg4815", "annotation ANN2CJK2"],
      ["RPT2NDTE", "abstract RPT2NDTE"],
    ],
  },
  {
    search: "exact -group",
    rows: [
      ["ART2FULL", "item ART2FULL"],
      ["ART2FULLg4815", "annotation ANN2GRUP"],
      ["TIE2AAAA", "abstract TIE2AAAA"],
    ],
  },
];

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the relevance order of a search${skip}`,
  () => {
    it.effect(
      "orders the rows of five searches on Items by the hit that placed each row",
      () =>
        Effect.gen(function* () {
          using database = openSearchDatabase();
          const reads = yield* searchReads(database.db);
          const orders = [];
          for (const { search } of SEARCHES) {
            const answer = yield* reads.query(ITEMS, {
              search,
              fields: [],
              limit: null,
            });
            const placing = new Map<string, string>();
            for (const hit of answer.found.flatMap(({ hits }) => hits)) {
              const row = indexedKeyOf(database.sqlite, hit.parentItemID);
              if (!placing.has(row)) placing.set(row, `${hit.kind} ${hit.key}`);
            }
            orders.push({
              search,
              rows: answeredRows(answer).map(
                (row) => [row, placing.get(row)] as const,
              ),
            });
          }
          expect(orders).toEqual(SEARCHES);
        }).pipe(Effect.scoped),
    );
  },
);
