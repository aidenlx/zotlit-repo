import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import type { ZoteroDatabase } from "@zotlit/db";
import { UNIT_TERMS } from "@zotlit/db/search";
import type { SearchKind, SearchRequest } from "@zotlit/item-query";
import { SEARCH_KINDS } from "@zotlit/item-query";
import { parseSearch } from "@zotlit/shared/search-string";

import { read } from "./connection.ts";
import type { FindOptions } from "./unit-search.ts";
import { findUnits } from "./unit-search.ts";

import {
  FIXTURE_LIBRARY,
  indexedFile,
} from "#__fixtures__/full-text-search.ts";
import { unitLibrarySeed } from "#__fixtures__/unit-library.ts";
import { DbUnavailable } from "#contract/rpc.ts";

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

const TITLE_FIELD = 10;
const ADDED = "'2001-01-01 00:00:00'";
const PDF_OF_PAPER_1 = 101;
const ZWSP = "\u{200b}";

const SEED = `${unitLibrarySeed()}
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    (8, 1, ${ADDED}, ${ADDED}, 1, 'TWINKEY2'),
    (9, 1, ${ADDED}, ${ADDED}, 2, 'TWINKEY2'),
    (10, 1, ${ADDED}, ${ADDED}, 1, 'ZQUILL22'),
    (11, 1, ${ADDED}, ${ADDED}, 1, 'TWINKEY1'),
    (240, 4, ${ADDED}, ${ADDED}, 1, 'ZWSPANN2');
  insert into itemDataValues (valueID, value) values
    (9100, 'Quillon twins of the long river towns'), (9101, 'Quillon');
  insert into itemData (itemID, fieldID, valueID) values
    (8, ${TITLE_FIELD}, 9100), (9, ${TITLE_FIELD}, 9100), (10, ${TITLE_FIELD}, 9101),
    (11, ${TITLE_FIELD}, 9100);
  insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position) values
    (240, ${PDF_OF_PAPER_1}, 1, '', 'tessel${ZWSP}work', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}');`;

const SEED_ITEMS = 33;

const READY = { _tag: "Ready" } as const;

interface Find extends Partial<FindOptions> {
  readonly kinds?: readonly SearchKind[];
  readonly libraryIDs?: readonly number[];
}

const request = (
  search: string,
  { kinds = SEARCH_KINDS, libraryIDs = [1] }: Find = {},
): SearchRequest => ({
  terms: parseSearch(search, []).terms,
  kinds,
  libraryIDs,
});

const find = (db: ZoteroDatabase, search: string, options: Find = {}) =>
  findUnits((f) => read(db, f), request(search, options), {
    items: options.items ?? READY,
    ...(options.window !== undefined && { window: options.window }),
  });

const hitsOf = (db: ZoteroDatabase, search: string, options?: Find) =>
  Effect.map(find(db, search, options), ({ hits }) =>
    hits.map(({ kind, key, libraryID }) => [kind, key, libraryID] as const),
  );

const keys = (db: ZoteroDatabase, search: string) =>
  Effect.map(find(db, search, { kinds: ["item"] }), ({ hits }) =>
    hits.map(({ key }) => key),
  );

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the search of the item record${skip}`,
  () => {
    it.effect(
      "matches each term as a phrase, and each term in one record",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          expect({
            phrase: yield* keys(index.db, '"prospect theory"'),
            reversed: yield* keys(index.db, '"theory prospect"'),
            creators: (yield* keys(index.db, "tversky kahneman")).toSorted(),
            columns: yield* keys(index.db, "tversky econometrica"),
            apart: yield* keys(index.db, "tristes econometrica"),
          }).toEqual({
            phrase: ["GAZZZZZ2"],
            reversed: [],
            creators: ["GAZZZZZ2", "GAZZZZZ3"],
            columns: ["GAZZZZZ2"],
            apart: [],
          });
        }),
    );

    it.effect(
      "removes the records of an excluded term, and gives no record for excluded terms alone",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          expect({
            excluded: yield* keys(index.db, "kahneman -tversky"),
            alone: yield* keys(index.db, "-kahneman"),
          }).toEqual({ excluded: ["GAZZZZZY"], alone: [] });
        }),
    );

    it.effect(
      "matches the last unquoted term of 5 letters as a prefix, and a term of 4 letters or a quoted term exactly",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          expect({
            five: yield* keys(index.db, "tropi"),
            four: yield* keys(index.db, "trop"),
            quoted: yield* keys(index.db, '"tropi"'),
            notLast: yield* keys(index.db, "tropi lévi"),
          }).toEqual({ five: ["GAZZZZZ4"], four: [], quoted: [], notLast: [] });
        }),
    );

    it.effect(
      "keeps the requested libraries, and orders records of the same score by key, then by the place of their library in the request",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const twins = (libraryIDs: readonly number[]) =>
            hitsOf(index.db, '"quillon twins"', {
              kinds: ["item"],
              libraryIDs,
            });
          expect({
            first: yield* twins([1, 2]),
            second: yield* twins([2, 1]),
            group: yield* twins([2]),
            none: yield* twins([]),
          }).toEqual({
            first: [
              ["item", "TWINKEY1", 1],
              ["item", "TWINKEY2", 1],
              ["item", "TWINKEY2", 2],
            ],
            second: [
              ["item", "TWINKEY1", 1],
              ["item", "TWINKEY2", 2],
              ["item", "TWINKEY2", 1],
            ],
            group: [["item", "TWINKEY2", 2]],
            none: [],
          });
        }),
    );

    it.effect(
      "reads only the newest records of the window, and says that it cut the answer when a match is older",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const kahneman = (window: number) =>
            Effect.map(
              find(index.db, "kahneman", { kinds: ["item"], window }),
              ({ hits, indexes }) => [
                hits.map(({ key }) => key).toSorted(),
                indexes,
              ],
            );
          expect({
            all: yield* kahneman(3),
            newest: yield* kahneman(2),
          }).toEqual({
            all: [
              ["GAZZZZZ2", "GAZZZZZ3", "GAZZZZZY"],
              [{ index: "items", state: READY, cut: false }],
            ],
            newest: [
              ["GAZZZZZ2", "GAZZZZZ3"],
              [{ index: "items", state: READY, cut: true }],
            ],
          });
        }),
    );
  },
);

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the search of the item record and the units on one index file${skip}`,
  () => {
    it.effect(
      "orders the hits by kind, then by score, then by key, then by the place of their library in the request",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const found = yield* find(index.db, "quillon", {
            libraryIDs: [1, 2],
          });
          expect(
            found.hits.map(({ kind, key, libraryID }) => [
              kind,
              key,
              libraryID,
            ]),
          ).toEqual([
            ["item", "ZQUILL22", 1],
            ["item", "TWINKEY1", 1],
            ["item", "TWINKEY2", 1],
            ["item", "TWINKEY2", 2],
            ["annotation", "QCMNT222", 1],
            ["annotation", "QTEXT222", 1],
            ["abstract", "GAZZZZZ2", 1],
          ]);
          expect(found.indexes).toEqual([
            { index: "items", state: READY, cut: false },
            { index: "units", state: READY, cut: false },
          ]);
        }),
    );

    it.effect("gives the item, the attachment and the parent of each hit", () =>
      Effect.gen(function* () {
        using index = indexedFile(SEED);
        const found = yield* find(index.db, "quillon");
        expect(
          found.hits.map(({ key, itemID, attachmentID, parentItemID }) => [
            key,
            itemID,
            attachmentID,
            parentItemID,
          ]),
        ).toEqual([
          ["ZQUILL22", 10, null, 10],
          ["TWINKEY1", 11, null, 11],
          ["TWINKEY2", 8, null, 8],
          ["QCMNT222", 201, PDF_OF_PAPER_1, 1],
          ["QTEXT222", 202, PDF_OF_PAPER_1, 1],
          ["GAZZZZZ2", 2, null, 2],
        ]);
      }),
    );

    it.effect("reads only the indexes of the kinds it names", () =>
      Effect.gen(function* () {
        using index = indexedFile(SEED);
        const indexed = (kinds: readonly SearchKind[]) =>
          Effect.map(
            find(index.db, "quillon", { kinds }),
            ({ hits, indexes }) => ({
              kinds: [...new Set(hits.map(({ kind }) => kind))],
              indexes: indexes.map(({ index }) => index),
            }),
          );
        expect({
          item: yield* indexed(["item"]),
          annotation: yield* indexed(["annotation"]),
          abstract: yield* indexed(["abstract"]),
          none: yield* indexed([]),
        }).toEqual({
          item: { kinds: ["item"], indexes: ["items"] },
          annotation: { kinds: ["annotation"], indexes: ["units"] },
          abstract: { kinds: ["abstract"], indexes: ["units"] },
          none: { kinds: [], indexes: [] },
        });
      }),
    );

    it.effect(
      "finds a stored comment with U+200B inside a word by the same term",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const found = yield* hitsOf(index.db, `tessel${ZWSP}work`, {
            kinds: ["annotation"],
          });
          expect(found).toEqual([["annotation", "ZWSPANN2", 1]]);
        }),
    );

    it.effect(
      "says for each index that it cut the answer when a match is older than its window",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const found = yield* find(index.db, "quillon", { window: 1 });
          expect({
            hits: found.hits.map(({ kind, key }) => [kind, key]),
            indexes: found.indexes,
          }).toEqual({
            hits: [
              ["item", "TWINKEY1"],
              ["abstract", "GAZZZZZ2"],
            ],
            indexes: [
              { index: "items", state: READY, cut: true },
              { index: "units", state: READY, cut: true },
            ],
          });
        }),
    );

    it.effect(
      "says that each index cut the answer when the search has more terms than it reads",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const many = Array.from({ length: UNIT_TERMS }, () => "quillon");
          const found = yield* find(index.db, [...many, "notes"].join(" "));
          expect(found.indexes).toEqual([
            { index: "items", state: READY, cut: true },
            { index: "units", state: READY, cut: true },
          ]);
        }),
    );

    it.effect(
      "answers that the units build, with the hits of the units that exist, and gives the state of the item index that it is given",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          index.sqlite
            .exec(`delete from unitIndex where rowid in (select unitID from unitIndexUnits where itemID > 201);
        delete from unitIndexUnits where itemID > 201;
        insert into unitIndexMeta (key, value) values ('cursor', 201)`);
          const building = { _tag: "Building", done: 1, total: 2 } as const;
          const found = yield* find(index.db, "quillon", { items: building });
          expect({
            hits: found.hits.map(({ kind, key }) => [kind, key]),
            indexes: found.indexes,
          }).toEqual({
            hits: [
              ["item", "ZQUILL22"],
              ["item", "TWINKEY1"],
              ["item", "TWINKEY2"],
              ["annotation", "QCMNT222"],
              ["abstract", "GAZZZZZ2"],
            ],
            indexes: [
              { index: "items", state: building, cut: false },
              {
                index: "units",
                state: { _tag: "Building", done: 17, total: SEED_ITEMS },
                cut: false,
              },
            ],
          });
        }),
    );

    it.effect(
      "answers that the item index is unavailable when its table is missing, and still gives the units",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          index.sqlite.exec("drop table itemIndex");
          const found = yield* find(index.db, "quillon");
          expect({
            hits: found.hits.map(({ kind, key }) => [kind, key]),
            indexes: found.indexes,
          }).toEqual({
            hits: [
              ["annotation", "QCMNT222"],
              ["annotation", "QTEXT222"],
              ["abstract", "GAZZZZZ2"],
            ],
            indexes: [
              {
                index: "items",
                state: { _tag: "Unavailable", reason: "index" },
                cut: false,
              },
              { index: "units", state: READY, cut: false },
            ],
          });
        }),
    );

    it.effect(
      "answers that each index is unavailable when the terms cannot be read",
      () =>
        Effect.gen(function* () {
          const found = yield* findUnits(
            () => Effect.fail(DbUnavailable.make({ message: "no tokenizer" })),
            request("quillon"),
            { items: READY },
          );
          expect(found).toEqual({
            hits: [],
            indexes: [
              {
                index: "items",
                state: { _tag: "Unavailable", reason: "index" },
                cut: false,
              },
              {
                index: "units",
                state: { _tag: "Unavailable", reason: "index" },
                cut: false,
              },
            ],
          });
        }),
    );
  },
);
