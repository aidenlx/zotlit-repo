import type { SearchReads } from "#__fixtures__/item-query/search-scenario.ts";
import type { SearchValues } from "#worker/item-query/value-counts.ts";
import { describe, expect, layer } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";

import type { SearchKind } from "@zotlit/item-query";
import { ITEMS } from "@zotlit/item-query";
import type { CitationsModel } from "@zotlit/item-query/citations-model";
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
import { papersIn, spanText } from "#core/search-input/year.ts";

class Reads extends Context.Service<Reads, SearchReads>()(
  "zotlit/query-views/SearchValuesReads",
) {}

const CITATIONS: CitationsModel = {
  cites: [
    ["ART2FULL", "BK2MNTH2"],
    ["CNF2TEXT", "BK2MNTH2"],
    ["ART2FULL", "TIE2AAAA"],
    ["RPT2NDTE", "TIE2AAAA"],
    ["ART2FULL", "TIE2CCCC"],
  ],
  copies: [
    ["TIE2CCCC", "UNI2CDE2"],
    ["ART2FULL", "CHP2YEAR", "ART2FULLg4815"],
    ["RPT2NDTE", "GRP2BK22g4815"],
  ],
};

const CITATION_KEYS = [
  ["BK2MNTH2", "marsh2014"],
  ["TIE2AAAA", "same2021"],
  ["TIE2BBBB", "same2021"],
  ["TIE2CCCC", "copies2020"],
  ["UNI2CDE2", "copies2020"],
] as const;

const scenario = Layer.effect(Reads)(
  Effect.gen(function* () {
    const { db, sqlite } = yield* Effect.acquireDisposable(
      Effect.sync(openSearchDatabase),
    );
    sqlite.exec(`insert into tags (name) values ('24" map');
      insert into itemTags (itemID, tagID, type)
        select itemID, last_insert_rowid(), 0 from items where key = 'BK2MNTH2'`);
    for (const [key, citationKey] of CITATION_KEYS)
      sqlite.exec(`insert or ignore into itemDataValues (value) values ('${citationKey}');
        insert into itemData (itemID, fieldID, valueID)
          select i.itemID, f.fieldID, v.valueID
          from items as i, fieldsCombined as f, itemDataValues as v
          where i.key = '${key}' and f.fieldName = 'citationKey' and v.value = '${citationKey}'`);
    return yield* searchReads(db, { citations: CITATIONS });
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

const valuesOf = Effect.fnUntraced(function* (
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
  return answeredResult(answer);
});

const offered = (...asked: Parameters<typeof valuesOf>) =>
  Effect.map(valuesOf(...asked), (values) => entriesOf(values));

const papersNamed = Effect.fnUntraced(function* (typed: string) {
  const { run } = yield* Reads;
  const answer = yield* run(
    readSearchValues(
      { key: "cites", search: null, typed },
      SCENARIO_SEARCH_LIBRARIES,
    ),
  );
  return entriesOf(answeredResult(answer)).map(([value]) => value);
});

const LIBRARY_VALUES: { readonly [Key in SearchKey]: [string, number][] } = {
  tag: [
    ["method", 3],
    ["tie", 3],
    ["to-read", 3],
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
    ["attachment", 1],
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
  color: [["yellow", 3]],
  cites: [
    ["TIE2AAAA", 2],
    ["marsh2014", 2],
    ["copies2020", 1],
  ],
  citedby: [
    ["ART2FULL", 3],
    ["CNF2TEXT", 1],
    ["RPT2NDTE", 1],
  ],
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
  { search: "cites:TIE2AAAA" },
  { search: "cites:TIE2AAAA OR cites:marsh2014" },
  { search: "cites:TIE2AAAA -year:2020" },
  { search: "cites:TIE2AAAA color:yellow" },
  { search: "cites:TIE2AAAA -tag:method" },
  { search: "cites:marsh2014 sampling" },
  { search: "citedby:ART2FULL" },
  { search: "-citedby:ART2FULL" },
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

    it.effect.each(RESTS)(
      "gives for each span of years under $search in $searchKinds the count that the search with the span finds",
      ({ search, searchKinds }) =>
        Effect.gen(function* () {
          const { query } = yield* Reads;
          const values = yield* valuesOf("year", search, searchKinds);
          if (values.key !== "year") return expect.unreachable();
          const ends = [2018, 2020, 2021, 2024, null];
          const spans = ends.flatMap((from, at) =>
            ends.slice(at + 1).map((to) => ({ from, to })),
          );
          const found = yield* Effect.forEach(
            spans,
            (span) =>
              Effect.map(
                query(ITEMS, {
                  search: `${search} year:${spanText(span)}`,
                  ...(searchKinds && { searchKinds }),
                  fields: [],
                  limit: null,
                }),
                (answer) => [spanText(span), answeredRows(answer).length],
              ),
            { concurrency: 1 },
          );
          expect(
            spans.map((span) => [spanText(span), papersIn(values.years, span)]),
          ).toEqual(found);
        }),
    );

    it.effect.each([
      { part: "its citation key", typed: "MARSH" },
      { part: "its title", typed: "methods for" },
      { part: "its creator and year", typed: "hopper 2019" },
    ])("finds a paper that others cite by $part", ({ typed }) =>
      Effect.gen(function* () {
        const values = yield* papersNamed(typed);
        expect(values).toEqual(["marsh2014"]);
      }),
    );
  });
});

describe.skipIf(FIXTURE_LIBRARY === null)(
  "the authors of the whole library",
  () => {
    layer(
      Layer.effect(Reads)(
        Effect.gen(function* () {
          const { db, sqlite } = yield* Effect.acquireDisposable(
            Effect.sync(openSearchDatabase),
          );
          sqlite.exec(`
            insert into items (itemID, itemTypeID, dateModified, libraryID, key)
              select 9001, itemTypeID, dateModified, libraryID, 'NEW2LAST' from items where key = 'TIE2AAAA';
            insert into creators (creatorID, firstName, lastName, fieldMode) values
              (9001, 'Mina', 'Vell', 0), (9002, 'MINA', 'VELL', 0), (9003, 'mina', 'vell', 0),
              (9004, '', 'Vell', 1), (9005, '小明', '王', 0), (9006, null, 'Vell Institute', 1), (9007, 'Only', 'Trashed', 0);
            insert into itemCreators (itemID, creatorID, creatorTypeID, orderIndex)
              select itemID, creator.value ->> 1, (select min(creatorTypeID) from creatorTypes), 50 + creator.key
              from json_each('[["NEW2LAST", 9001], ["GRP2BK22", 9002], ["UNI2CDE2", 9003], ["TIE2BBBB", 9004], ["TIE2BBBB", 9005], ["BK2MNTH2", 9006], ["CHP2YEAR", 9002]]') as creator
                join items as i on i.key = creator.value ->> 0;
            insert into itemCreators (itemID, creatorID, creatorTypeID, orderIndex)
              select i.itemID, 9007, (select min(creatorTypeID) from creatorTypes), 60
              from items as i join deletedItems as d on d.itemID = i.itemID
              where i.itemID not in (select itemID from itemAttachments union select itemID from itemNotes union select itemID from itemAnnotations);
            update items set dateModified = '2030-01-01 00:00:00' where key in ('NEW2LAST', 'UNI2CDE2');`);
          return yield* searchReads(db);
        }),
      ),
      { timeout: 60_000 },
    )((it) => {
      it.effect(
        "are those that a read of each paper gives, with the same names, notes and order",
        () =>
          Effect.gen(function* () {
            const library = yield* valuesOf("author", null);
            const eachPaper = yield* valuesOf("author", "-tag:nowhere");
            expect(library).toEqual(eachPaper);
            const names = entriesOf(library).map(([value]) => value);
            expect(names.slice(0, 2)).toEqual(["Vell", "Mina Vell"]);
            expect(names).not.toContain("Trashed");
          }),
      );
    });
  },
);
