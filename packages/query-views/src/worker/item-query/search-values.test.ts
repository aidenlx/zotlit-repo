import type { SearchReads } from "#__fixtures__/item-query/search-scenario.ts";
import type { SearchValues } from "#worker/item-query/value-counts.ts";
import { describe, expect, layer } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";

import type { SearchKind } from "@zotlit/item-query";
import { ITEMS } from "@zotlit/item-query";
import type { SearchKey } from "@zotlit/shared/search-string";
import { SEARCH_KEYS } from "@zotlit/shared/search-string";

import { readSearchValues } from "./search-values.ts";

import {
  answeredResult,
  answeredRows,
  FIXTURE_LIBRARY,
  openSearchDatabase,
  SCENARIO_SEARCH_LIBRARIES,
  searchReads,
} from "#__fixtures__/item-query/search-scenario.ts";
import { writtenValue } from "#core/search-input/caret.ts";

class Reads extends Context.Service<Reads, SearchReads>()(
  "zotlit/query-views/SearchValuesReads",
) {}

const scenario = Layer.effect(Reads)(
  Effect.gen(function* () {
    const { db, sqlite } = yield* Effect.acquireDisposable(
      Effect.sync(openSearchDatabase),
    );
    sqlite.exec(`insert into tags (name) values ('24" map');
      insert into itemTags (itemID, tagID, type)
        select itemID, last_insert_rowid(), 0 from items where key = 'BK2MNTH2'`);
    return yield* searchReads(db);
  }),
);

const entriesOf = (values: SearchValues): [string, number][] => {
  switch (values.key) {
    case "year":
      return values.years.map(({ year, papers }) => [String(year), papers]);
    case "collection":
      return values.collections.map(({ value, papers }) => [value, papers]);
    default:
      return values.values.map(({ value, papers }) => [value, papers]);
  }
};

const offered = Effect.fnUntraced(function* (
  key: SearchKey,
  search: string | null,
  searchKinds?: readonly SearchKind[],
) {
  const { run } = yield* Reads;
  const answer = yield* run(
    readSearchValues(
      { key, search, typed: "", ...(searchKinds && { searchKinds }) },
      SCENARIO_SEARCH_LIBRARIES,
    ),
  );
  return entriesOf(answeredResult(answer));
});

const LIBRARY_VALUES: { readonly [Key in SearchKey]: [string, number][] } = {
  tag: [
    ["tie", 3],
    ["to-read", 3],
    ["method", 2],
    ["methods", 2],
    ["100%_raw\\path", 1],
    ["attachment-method", 1],
    ["eclair", 1],
    ["group-only", 1],
  ],
  author: [
    ["Lovelace", 3],
    ["Hopper", 2],
    ["Same", 2],
    ["Turing", 1],
    ["World Health Organization", 1],
    ["Ünal", 1],
  ],
  year: [
    ["2018", 1],
    ["2019", 1],
    ["2020", 2],
    ["2021", 4],
    ["2022", 1],
    ["2024", 1],
  ],
  type: [
    ["journalArticle", 6],
    ["book", 2],
    ["bookSection", 2],
    ["conferencePaper", 1],
    ["report", 1],
  ],
  collection: [
    ["Teaching", 1],
    ["Teaching/Methods", 1],
    ["Thesis/Methods", 2],
    ["Thesis", 2],
    ["Methods", 4],
  ],
  color: [["yellow", 2]],
};

const RESTS: readonly {
  search: string;
  searchKinds?: readonly SearchKind[];
}[] = [
  { search: "sampling" },
  { search: "review" },
  { search: "sampling", searchKinds: ["annotation"] },
  { search: "sampling", searchKinds: ["abstract"] },
  { search: "color:yellow" },
  { search: "-color:yellow" },
  { search: "-tag:method" },
  { search: "tag:method -color:red" },
  { search: "author:Lovelace OR author:Hopper" },
];

describe.skipIf(FIXTURE_LIBRARY === null)("the values of a search key", () => {
  layer(scenario, { timeout: 60_000 })((it) => {
    it.effect.each(SEARCH_KEYS)("offers each %s of the libraries", (key) =>
      Effect.gen(function* () {
        const values = yield* offered(key, null);
        expect(values).toEqual(LIBRARY_VALUES[key]);
      }),
    );

    it.effect.each(
      RESTS.flatMap((rest) => SEARCH_KEYS.map((key) => ({ ...rest, key }))),
    )(
      "gives for $key under $search in $searchKinds the count that the search with the value finds, and leaves out no value that finds a paper",
      ({ key, search, searchKinds }) =>
        Effect.gen(function* () {
          const { query } = yield* Reads;
          const offers = yield* offered(key, search, searchKinds);
          const values = new Map([
            ...LIBRARY_VALUES[key].map(([value]) => [value, 0] as const),
            ...offers,
          ]);
          const found = yield* Effect.forEach(
            values.keys(),
            (value) =>
              Effect.map(
                query(ITEMS, {
                  search: `${search} ${key}:${writtenValue(key, value)}`,
                  ...(searchKinds && { searchKinds }),
                  fields: [],
                  limit: null,
                }),
                (answer) => [value, answeredRows(answer).length] as const,
              ),
            { concurrency: 1 },
          );
          expect([...values]).toEqual(found);
        }),
    );
  });
});
