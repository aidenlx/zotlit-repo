import type { SearchIndexState } from "#contract/rpc.ts";
import type { LocalItemSearchOptions } from "#desktop/local-search.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterAll } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { UNIT_TERMS } from "@zotlit/db/search/limits";
import type {
  FoundUnits,
  HitCondition,
  SearchKind,
  SearchRequest,
} from "@zotlit/item-query";
import { SEARCH_KINDS } from "@zotlit/item-query";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { parseSearch } from "@zotlit/shared/search-string";

import { Connection, read } from "./connection.ts";
import {
  ItemSearch,
  layerAbsentItemSearch,
  layerFullTextItemSearch,
} from "./item-search.ts";
import type { FindOptions } from "./unit-search.ts";
import { findUnits, namedPapers } from "./unit-search.ts";

import {
  FIXTURE_LIBRARY,
  indexedFile,
  layerFixtureItemSearch,
  withSearchTokenizer,
} from "#__fixtures__/full-text-search.ts";
import { fileConfig } from "#__fixtures__/in-process.ts";
import { unitLibrarySeed } from "#__fixtures__/unit-library.ts";
import { DbUnavailable } from "#contract/rpc.ts";
import { layerLocalItemSearch } from "#desktop/local-search.ts";
import { layerSource } from "#desktop/source.ts";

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
    (240, 4, ${ADDED}, ${ADDED}, 1, 'ZWSPANN2'),
    (242, 1, ${ADDED}, ${ADDED}, 1, 'FIGURES2'),
    (243, 4, ${ADDED}, ${ADDED}, 1, 'FIGMARG2'),
    (244, 4, ${ADDED}, ${ADDED}, 1, 'FIGDRAW2'),
    (245, 5, ${ADDED}, ${ADDED}, 1, 'QNOTE222');
  insert into itemDataValues (valueID, value) values
    (9100, 'Quillon twins of the long river towns'), (9101, 'Quillon'),
    (9102, 'Figures of speech');
  insert into itemData (itemID, fieldID, valueID) values
    (8, ${TITLE_FIELD}, 9100), (9, ${TITLE_FIELD}, 9100), (10, ${TITLE_FIELD}, 9101),
    (11, ${TITLE_FIELD}, 9100), (242, ${TITLE_FIELD}, 9102);
  insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position) values
    (240, ${PDF_OF_PAPER_1}, 1, '', 'tessel${ZWSP}work', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}'),
    (243, ${PDF_OF_PAPER_1}, 1, '', 'figures in the margin', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}'),
    (244, ${PDF_OF_PAPER_1}, 1, '', 'figures to redraw', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}');
  insert into itemNotes (itemID, parentItemID, note, title) values
    (245, 1, '<div class="zotero-note znv1"><p>quillon in a reading note</p></div>', 'quillon in a reading note');
  insert into tags (tagID, name) values (1, 'theory'), (2, 'Theory'), (3, 'paper-wide'), (4, 'pdf-wide');
  insert into itemTags (itemID, tagID, type) values (11, 1, 0), (201, 1, 0), (245, 1, 0), (1, 3, 0), (${PDF_OF_PAPER_1}, 4, 0);
  update itemAnnotations set color = '#ff6666' where itemID = 202;`;

const SEED_ITEMS = 42;

const READY = { _tag: "Ready", updating: false } as const;

interface Find extends Partial<FindOptions> {
  readonly kinds?: readonly SearchKind[];
  readonly libraryIDs?: readonly number[];
  readonly hit?: HitCondition;
}

const request = (
  search: string,
  { kinds = SEARCH_KINDS, libraryIDs = [1], hit }: Find = {},
): SearchRequest => ({
  terms: parseSearch(search, []).terms,
  kinds,
  libraryIDs,
  hit: hit ?? null,
});

const find = (db: ZoteroDatabase, search: string, options: Find = {}) =>
  findUnits((f) => read(db, f), request(search, options), {
    items: options.items ?? READY,
    unitsUpdating: false,
    ...(options.window !== undefined && { window: options.window }),
    ...(options.cursor !== undefined && { cursor: options.cursor }),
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
      "matches the last word that is not excluded as a prefix on both indexes, so figure -redraw finds figures",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const hits = yield* hitsOf(index.db, "figure -redraw");
          expect(hits).toEqual([
            ["item", "FIGURES2", 1],
            ["annotation", "FIGMARG2", 1],
          ]);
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

const HIDDEN_UNITS: readonly (readonly [
  label: string,
  change: string,
  search: string,
  hits: readonly string[],
])[] = [
  [
    "an annotation of a trashed PDF, of a trashed paper or of a standalone PDF",
    "",
    "zephyr",
    ["annotation ZEPKEPT2"],
  ],
  [
    "a unit whose item is gone",
    "delete from items where key = 'ZEPKEPT2'",
    "zephyr",
    [],
  ],
  [
    "a unit whose item is in the trash",
    "insert into deletedItems (itemID) select itemID from items where key = 'ZEPKEPT2'",
    "zephyr",
    [],
  ],
  [
    "a child note that is a standalone note now",
    "update itemNotes set parentItemID = null where itemID = 301",
    "wharfage",
    [],
  ],
];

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
            ["note", "QNOTE222", 1],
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
          ["QNOTE222", 245, null, 1],
          ["GAZZZZZ2", 2, null, 2],
        ]);
      }),
    );

    it.effect(
      "joins the rows of each window in one turn for each rowsPerTurn rows, and gives the same hits",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const counted = (rowsPerTurn?: number) => {
            let reads = 0;
            return Effect.map(
              findUnits(
                (f) => {
                  reads++;
                  return read(index.db, f);
                },
                request("quillon"),
                {
                  items: READY,
                  unitsUpdating: false,
                  ...(rowsPerTurn !== undefined && { rowsPerTurn }),
                },
              ),
              ({ hits }) => ({ reads, hits: hits.map(({ key }) => key) }),
            );
          };
          const whole = yield* counted();
          expect(whole.hits).toEqual(QUILLON.map((hit) => hit.split(" ")[1]));
          const single = yield* counted(1);
          expect(single).toEqual({ reads: whole.reads + 6, hits: whole.hits });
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
          note: yield* indexed(["note"]),
          none: yield* indexed([]),
        }).toEqual({
          item: { kinds: ["item"], indexes: ["items"] },
          annotation: { kinds: ["annotation"], indexes: ["units"] },
          abstract: { kinds: ["abstract"], indexes: ["units"] },
          note: { kinds: ["note"], indexes: ["units"] },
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
              ["note", "QNOTE222"],
            ],
            indexes: [
              { index: "items", state: READY, cut: true },
              { index: "units", state: READY, cut: true },
            ],
          });
        }),
    );

    it.effect.each([
      { window: 1, reads: 4, most: 2 },
      { window: 2, reads: 2, most: 4 },
    ])(
      "reads the matches below the cursor of each index, one window of $window matches of each index in a read, and gives the cursor of the next read",
      ({ window, reads: count, most }) =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          let found = yield* find(index.db, "quillon", { window });
          const reads = [found];
          for (
            let turn = 0;
            (found.next ?? null) !== null && turn < 10;
            turn++
          ) {
            found = yield* find(index.db, "quillon", {
              window,
              cursor: found.next!,
            });
            reads.push(found);
          }
          expect({
            reads: reads.length,
            most: Math.max(...reads.map(({ hits }) => hits.length)),
            hits: reads
              .flatMap(({ hits }) =>
                hits.map(({ kind, key }) => `${kind} ${key}`),
              )
              .toSorted(),
            last: Object.fromEntries(
              reads.flatMap(({ indexes }) =>
                indexes.map((coverage) => [coverage.index, coverage]),
              ),
            ),
          }).toEqual({
            reads: count,
            most,
            hits: QUILLON.toSorted(),
            last: {
              items: { index: "items", state: READY, cut: false },
              units: { index: "units", state: READY, cut: false },
            },
          });
        }),
    );

    it.effect(
      "says that each index cut the answer and dropped terms when the search has more terms than it reads",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const many = Array.from({ length: UNIT_TERMS }, () => "quillon");
          const found = yield* find(index.db, [...many, "notes"].join(" "));
          expect(found.indexes).toEqual([
            { index: "items", state: READY, cut: true, droppedTerms: true },
            { index: "units", state: READY, cut: true, droppedTerms: true },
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
      "answers that the units build, and reads no unit, from a unit index of another tokenizer",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          index.sqlite.exec(
            "update unitIndexMeta set value = 2 where key = 'tokenizer'",
          );
          const found = yield* find(index.db, "quillon", {
            kinds: ["annotation"],
          });
          expect(summary(found)).toEqual({
            hits: [],
            indexes: [
              ["units", { _tag: "Building", done: 0, total: SEED_ITEMS }],
            ],
          });
        }),
    );

    it.effect.each(HIDDEN_UNITS)(
      "gives no hit for %s",
      ([, change, search, hits]) =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          index.sqlite.exec(change);
          const found = yield* find(index.db, search);
          expect(summary(found).hits).toEqual(hits);
        }),
    );

    it.effect(
      "ranks a match in the comment of an annotation above the same words in the text of another one",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(`${SEED}
            insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
              (246, 4, ${ADDED}, ${ADDED}, 1, 'CJKTEXT2'), (247, 4, ${ADDED}, ${ADDED}, 1, 'CJKWCMT2');
            insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position) values
              (246, ${PDF_OF_PAPER_1}, 1, '研究方法', '', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}'),
              (247, ${PDF_OF_PAPER_1}, 1, '', '研究方法', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}');`);
          const found = yield* find(index.db, "研究方法");
          expect(summary(found).hits).toEqual([
            "annotation CJKWCMT2",
            "annotation CJKTEXT2",
            "abstract GAZZZZZ3",
          ]);
        }),
    );

    it.effect(
      "ranks a unit with the exact word above a unit with a longer word of the prefix",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const found = yield* find(index.db, "monri");
          expect(summary(found).hits).toEqual([
            "annotation MEXACT22",
            "annotation MLNGER22",
          ]);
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
              ["note", "QNOTE222"],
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
            { items: READY, unitsUpdating: false },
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
            next: null,
          });
        }),
    );
  },
);

const UNAVAILABLE = { _tag: "Unavailable", reason: "index" } as const;

const findWith = (
  itemSearch: Layer.Layer<ItemSearch, never, Connection>,
  connection: Layer.Layer<Connection>,
  search: string,
) =>
  Effect.flatMap(Effect.service(ItemSearch), (searching) =>
    searching.find(request(search)),
  ).pipe(Effect.provide(Layer.provide(itemSearch, connection)));

const connectionOf = (
  db: ZoteroDatabase,
  state?: SearchIndexState,
  borrow: Connection["Service"]["borrow"] = Effect.succeed(db),
) =>
  Layer.succeed(Connection)(
    stubService<Connection["Service"]>("Connection", {
      borrow,
      searchIndex: state && {
        state: Effect.succeed(state),
        changes: Stream.empty,
      },
    }),
  );

const summary = ({ hits, indexes }: FoundUnits) => ({
  hits: hits.map(({ kind, key }) => `${kind} ${key}`),
  indexes: indexes.map(({ index, state }) => [index, state]),
});

const QUILLON = [
  "item ZQUILL22",
  "item TWINKEY1",
  "item TWINKEY2",
  "annotation QCMNT222",
  "annotation QTEXT222",
  "note QNOTE222",
  "abstract GAZZZZZ2",
];

const directory = mkdtempSync(join(tmpdir(), "zotlit-find-units-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function localConfig(searchIndex: "loaded" | "missing" | null, more = "") {
  const databasePath = join(
    mkdtempSync(join(directory, "zotero-")),
    "zotero.sqlite",
  );
  {
    using db = new DatabaseSync(databasePath);
    createFixtureSchema(db);
    db.exec(SEED + more);
  }
  return {
    ...fileConfig(databasePath, null),
    searchIndex:
      searchIndex === null
        ? null
        : {
            library:
              searchIndex === "loaded"
                ? FIXTURE_LIBRARY!
                : join(directory, "missing-library"),
            version: 1,
            path: join(databasePath, "..", "search.sqlite"),
          },
  };
}

const localLayer = (config: ReturnType<typeof localConfig>) =>
  Layer.provide(
    layerLocalItemSearch(config),
    layerSource({ initial: config }).pipe(Layer.provide(NodeFileSystem.layer)),
  );

const findLocal = (searchIndex: "loaded" | "missing" | null) => {
  const config = localConfig(searchIndex);
  return findWith(
    layerLocalItemSearch(config),
    layerSource({ initial: config }).pipe(Layer.provide(NodeFileSystem.layer)),
    "quillon",
  );
};

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the search port of each ItemSearch layer${skip}`,
  () => {
    it.effect.each([
      ["Ready", { _tag: "Ready", updating: false }, READY],
      ["Ready and updating", { _tag: "Ready", updating: true }, READY],
      ["Idle", { _tag: "Idle" }, READY],
      [
        "Building",
        { _tag: "Building", done: 3, total: 9 },
        { _tag: "Building", done: 3, total: 9 },
      ],
    ] as const)(
      "reads both indexes of the online library while the item index is %s",
      ([, state, items]) =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const found = yield* findWith(
            layerFullTextItemSearch({ slipTerms: 8 }),
            connectionOf(index.db, state),
            "quillon",
          );
          expect(summary(found)).toEqual({
            hits: QUILLON,
            indexes: [
              ["items", items],
              ["units", READY],
            ],
          });
        }),
    );

    it.effect.each([
      ["Unavailable", { _tag: "Unavailable", problem: "closed" }, UNAVAILABLE],
      [
        "without the Search Tokenizer",
        { _tag: "ComponentMissing", component: "search-tokenizer" },
        { _tag: "Unavailable", reason: "search-tokenizer" },
      ],
      [
        "without the SQLite Engine",
        { _tag: "ComponentMissing", component: "sqlite-engine" },
        { _tag: "Unavailable", reason: "sqlite-engine" },
      ],
    ] as const)(
      "answers that both indexes of the online library are unavailable while the item index is %s",
      ([, state, unavailable]) =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const found = yield* findWith(
            layerFullTextItemSearch({ slipTerms: 8 }),
            connectionOf(index.db, state),
            "quillon",
          );
          expect(summary(found)).toEqual({
            hits: [],
            indexes: [
              ["items", unavailable],
              ["units", unavailable],
            ],
          });
        }),
    );

    it.effect(
      "reads the unit index of the online library while the item index is Incomplete, and says that the units are updating",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const found = yield* findWith(
            layerFullTextItemSearch({ slipTerms: 8 }),
            connectionOf(index.db, { _tag: "Incomplete", problem: "disk" }),
            "quillon",
          );
          expect(summary(found)).toEqual({
            hits: QUILLON.filter((hit) => !hit.startsWith("item ")),
            indexes: [
              ["items", UNAVAILABLE],
              ["units", { _tag: "Ready", updating: true }],
            ],
          });
        }),
    );

    it.effect(
      "reads the item index of the online library below a cursor that names it alone",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const found = yield* Effect.flatMap(
            Effect.service(ItemSearch),
            (searching) =>
              searching.findNext(request("quillon"), { items: 11 }),
          ).pipe(
            Effect.provide(
              Layer.provide(
                layerFullTextItemSearch({ slipTerms: 8 }),
                connectionOf(index.db, READY_NOW),
              ),
            ),
          );
          expect({ ...summary(found), next: found.next }).toEqual({
            hits: ["item ZQUILL22", "item TWINKEY2"],
            indexes: [["items", READY]],
            next: null,
          });
        }),
    );

    it.effect(
      "reads both indexes of a source with no item index state, and answers that both are unavailable when the connection fails",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const stateless = yield* findWith(
            layerFullTextItemSearch({ slipTerms: 8 }),
            connectionOf(index.db),
            "quillon",
          );
          const failed = yield* findWith(
            layerFullTextItemSearch({ slipTerms: 8 }),
            connectionOf(
              index.db,
              { _tag: "Ready", updating: false },
              Effect.fail(DbUnavailable.make({ message: "closed" })),
            ),
            "quillon",
          );
          expect({
            stateless: summary(stateless),
            failed: summary(failed),
          }).toEqual({
            stateless: {
              hits: QUILLON,
              indexes: [
                ["items", READY],
                ["units", READY],
              ],
            },
            failed: {
              hits: [],
              indexes: [
                ["items", UNAVAILABLE],
                ["units", UNAVAILABLE],
              ],
            },
          });
        }),
    );

    it.effect(
      "answers that both indexes are unavailable with no Search Tokenizer",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const absent = yield* findWith(
            layerAbsentItemSearch,
            connectionOf(index.db),
            "quillon",
          );
          const local = yield* findLocal(null);
          const missing = {
            hits: [],
            indexes: [
              ["items", { _tag: "Unavailable", reason: "search-tokenizer" }],
              ["units", { _tag: "Unavailable", reason: "search-tokenizer" }],
            ],
          };
          expect({ absent: summary(absent), local: summary(local) }).toEqual({
            absent: missing,
            local: missing,
          });
        }),
    );

    it.effect(
      "answers that both indexes of the local Zotero database are unavailable when its index fails to open",
      () =>
        Effect.map(findLocal("missing"), (found) =>
          expect(summary(found)).toEqual({
            hits: [],
            indexes: [
              ["items", UNAVAILABLE],
              ["units", UNAVAILABLE],
            ],
          }),
        ),
    );

    it.effect(
      "answers that the item index of the local Zotero database builds, with the progress at the start of its first build",
      () =>
        Effect.map(findLocal("loaded"), (found) =>
          expect(found.indexes[0]).toMatchObject({
            index: "items",
            state: { _tag: "Building", done: 0 },
          }),
        ),
    );

    it.effect("finds the hits of both indexes in the test fixture", () =>
      Effect.gen(function* () {
        const sqlite = new DatabaseSync(":memory:", { allowExtension: true });
        withSearchTokenizer(sqlite);
        createFixtureSchema(sqlite);
        sqlite.exec(SEED);
        using _sqlite = { [Symbol.dispose]: () => sqlite.close() };
        const found = yield* findWith(
          layerFixtureItemSearch,
          connectionOf(connectClient(sqlite)),
          "quillon",
        );
        expect(summary(found)).toEqual({
          hits: QUILLON,
          indexes: [
            ["items", READY],
            ["units", READY],
          ],
        });
      }),
    );
  },
);

const BASIL = 400;
const BASIL_IDS = Array.from({ length: BASIL }, (_, place) => 3000 + place);
const BASIL_SEED = `
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    ${BASIL_IDS.map((itemID) => `(${itemID}, 4, ${ADDED}, ${ADDED}, 1, 'BAS${String(itemID).padStart(5, "0")}')`).join(", ")};
  insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position) values
    ${BASIL_IDS.map((itemID) => `(${itemID}, ${PDF_OF_PAPER_1}, 1, '', 'basil ${itemID}', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}')`).join(", ")};`;

const THYME_EDIT = `begin;
  update itemAnnotations set comment = 'thyme ' || itemID where itemID >= 3000;
  update libraries set clientVersion = clientVersion + 1 where libraryID = 1;
  update items set clientDateModified = '2002-01-01 00:00:00', synced = 0,
    clientVersion = (select clientVersion from libraries where libraryID = 1) where itemID >= 3000;
  commit`;

const QUILLON_EDIT = `begin;
  insert into itemDataValues (valueID, value) values (9200, 'Quillon twins of the long river towns, revised');
  update itemData set valueID = 9200 where itemID = 8 and fieldID = ${TITLE_FIELD};
  update itemAnnotations set comment = 'quillon notes kept again' where itemID = 201;
  update libraries set clientVersion = clientVersion + 1 where libraryID = 1;
  update items set clientDateModified = '2002-01-01 00:00:00', synced = 0,
    clientVersion = (select clientVersion from libraries where libraryID = 1) where itemID in (8, 201);
  commit`;

const itemTypeIDOf = (name: string) =>
  `(select itemTypeID from itemTypesCombined where typeName = '${name}')`;
const itemIDOf = (key: string) =>
  `(select itemID from items where key = '${key}')`;
const valueIDOf = (value: string) =>
  `(select valueID from itemDataValues where value = '${value}')`;
const fieldIDOf = (name: string) =>
  `(select fieldID from fieldsCombined where fieldName = '${name}')`;

const HIGHLIGHTED_PDF = `
  insert into items (itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key) values
    (${itemTypeIDOf("journalArticle")}, ${ADDED}, ${ADDED}, ${ADDED}, 1, 'PAPRHIGH'),
    (${itemTypeIDOf("attachment")}, ${ADDED}, ${ADDED}, ${ADDED}, 1, 'PDF2HIGH'),
    (${itemTypeIDOf("annotation")}, ${ADDED}, ${ADDED}, ${ADDED}, 1, 'ANN2HIG1'),
    (${itemTypeIDOf("annotation")}, ${ADDED}, ${ADDED}, ${ADDED}, 1, 'ANN2HIG2');
  insert into itemDataValues (value) values ('Quintessence of harbour towns'), ('quint2024');
  insert into itemData (itemID, fieldID, valueID) values
    (${itemIDOf("PAPRHIGH")}, ${fieldIDOf("title")}, ${valueIDOf("Quintessence of harbour towns")}),
    (${itemIDOf("PAPRHIGH")}, ${fieldIDOf("citationKey")}, ${valueIDOf("quint2024")});
  insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path) values
    (${itemIDOf("PDF2HIGH")}, ${itemIDOf("PAPRHIGH")}, 0, 'application/pdf', 'storage:harbour.pdf');
  insert into itemAnnotations (itemID, parentItemID, type, text, color, sortIndex, position, isExternal) values
    (${itemIDOf("ANN2HIG1")}, ${itemIDOf("PDF2HIGH")}, 1, 'quintessence of the ledgers', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}', 0),
    (${itemIDOf("ANN2HIG2")}, ${itemIDOf("PDF2HIGH")}, 1, 'quintessence of the charts', '#ffd400', '00000|000001|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}', 0);`;

const ERASED: readonly (readonly [
  label: string,
  keys: readonly string[],
  hits: readonly string[],
])[] = [
  ["one highlight", ["ANN2HIG1"], ["item PAPRHIGH", "annotation ANN2HIG2"]],
  ["two highlights", ["ANN2HIG1", "ANN2HIG2"], ["item PAPRHIGH"]],
  [
    "the PDF with its highlights",
    ["PDF2HIGH", "ANN2HIG1", "ANN2HIG2"],
    ["item PAPRHIGH"],
  ],
];

const erase = (keys: readonly string[]) =>
  `delete from items where key in (${keys.map((key) => `'${key}'`).join(", ")});
  update libraries set clientVersion = clientVersion + 1 where libraryID = 1`;

function failingOnce(prefix: string): Disposable {
  const run = Object.getOwnPropertyDescriptor(StatementSync.prototype, "run")!;
  const original = run.value as (...params: unknown[]) => unknown;
  let armed = true;
  Object.defineProperty(StatementSync.prototype, "run", {
    ...run,
    value(this: StatementSync, ...params: unknown[]): unknown {
      const result = Reflect.apply(original, this, params);
      if (armed && this.sourceSQL.startsWith(prefix)) {
        armed = false;
        throw new Error(`The test fails the run of ${prefix} once`);
      }
      return result;
    },
  });
  return {
    [Symbol.dispose]: () => {
      Object.defineProperty(StatementSync.prototype, "run", run);
    },
  };
}

const READY_NOW = { _tag: "Ready", updating: false } as const;
const UPDATING = { _tag: "Ready", updating: true } as const;

const openLocal = (
  config: ReturnType<typeof localConfig>,
  options?: LocalItemSearchOptions,
) =>
  Effect.map(
    Layer.build(
      layerLocalItemSearch(config, options).pipe(
        Layer.provideMerge(
          layerSource({ initial: config }).pipe(
            Layer.provide(NodeFileSystem.layer),
          ),
        ),
      ),
    ),
    (context) => ({
      search: Context.get(context, ItemSearch),
      connection: Context.get(context, Connection),
    }),
  );

const statusIs = (
  search: ItemSearch["Service"],
  wanted: (state: SearchIndexState) => boolean,
) =>
  Effect.gen(function* () {
    const reached = yield* search.changes!.pipe(
      Stream.filter((event) => wanted(event.state)),
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    );
    const now = yield* search.status;
    if (wanted(now)) return yield* Fiber.interrupt(reached);
    yield* Fiber.join(reached);
  });

const isReady = (state: SearchIndexState) =>
  state._tag === "Ready" && !state.updating;

const coverage = ({ hits, indexes }: FoundUnits) => ({
  hits: hits.length,
  indexes: indexes.map(({ index, state }) => [index, state]),
});

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the search port of the local Zotero database while its index changes${skip}`,
  () => {
    it.effect(
      "answers that both indexes are updating while it writes the changed records, and that they are ready after it",
      () =>
        Effect.gen(function* () {
          const config = localConfig("loaded", BASIL_SEED);
          const held = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          let holding = false;
          const { search, connection } = yield* openLocal(config, {
            betweenSlices: Effect.suspend(() =>
              holding
                ? Effect.andThen(
                    Deferred.succeed(held, undefined),
                    Deferred.await(release),
                  )
                : Effect.yieldNow,
            ),
          });
          yield* search.find(request("basil"));
          yield* statusIs(search, isReady);
          {
            using db = new DatabaseSync(config.databasePath);
            db.exec(THYME_EDIT);
          }
          holding = true;
          yield* connection.refresh;
          yield* Deferred.await(held);
          const during = yield* search.find(request("thyme"));
          yield* Deferred.succeed(release, undefined);
          yield* statusIs(search, isReady);
          const after = yield* search.find(request("thyme"));
          expect({
            during: coverage(during).indexes,
            after: coverage(after),
          }).toEqual({
            during: [
              ["items", UPDATING],
              ["units", UPDATING],
            ],
            after: {
              hits: BASIL,
              indexes: [
                ["items", READY_NOW],
                ["units", READY_NOW],
              ],
            },
          });
        }).pipe(Effect.scoped),
      60_000,
    );

    it.effect(
      "gives a unit that an update moved above the first window between two reads, and an item that it changed in its place",
      () =>
        Effect.gen(function* () {
          const config = localConfig("loaded");
          const { search, connection } = yield* openLocal(config, {
            unitWindow: 1,
          });
          yield* search.find(request("quillon"));
          yield* statusIs(search, isReady);
          let found = yield* search.find(request("quillon"));
          const reads = [found];
          {
            using db = new DatabaseSync(config.databasePath);
            db.exec(QUILLON_EDIT);
          }
          yield* connection.refresh;
          while (found.next !== null && reads.length < 10) {
            found = yield* search.findNext(request("quillon"), found.next);
            reads.push(found);
          }
          expect({
            hits: reads
              .flatMap(({ hits }) =>
                hits.map(({ kind, key }) => `${kind} ${key}`),
              )
              .toSorted(),
            last: Object.fromEntries(
              reads.flatMap(({ indexes }) =>
                indexes.map(({ index, cut }) => [index, cut]),
              ),
            ),
          }).toEqual({
            hits: QUILLON.toSorted(),
            last: { items: false, units: false },
          });
        }).pipe(Effect.scoped),
      60_000,
    );

    it.effect(
      "reads the unit index when the first update step of a find fails, and says that the units are updating",
      () =>
        Effect.gen(function* () {
          const config = localConfig("loaded");
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { search } = yield* openLocal(config);
              yield* search.find(request("quillon"));
              yield* statusIs(search, isReady);
            }),
          );
          {
            using db = new DatabaseSync(config.databasePath);
            db.exec(QUILLON_EDIT);
          }
          using writer = new DatabaseSync(config.searchIndex!.path);
          writer.exec("begin immediate");
          const { search } = yield* openLocal(config);
          const found = yield* search.find(request("quillon"));
          const status = yield* search.status;
          writer.exec("rollback");
          expect({ status, found: summary(found) }).toEqual({
            status: { _tag: "Incomplete", problem: "database is locked" },
            found: {
              hits: QUILLON.filter((hit) => !hit.startsWith("item ")),
              indexes: [
                ["items", UNAVAILABLE],
                ["units", UPDATING],
              ],
            },
          });
        }).pipe(Effect.scoped),
      60_000,
    );

    it.effect(
      "reads the unit index and its marks when the update of the item index fails, and says that the units are updating",
      () =>
        Effect.gen(function* () {
          const config = localConfig("loaded", BASIL_SEED);
          const { search, connection } = yield* openLocal(config);
          yield* search.find(request("basil"));
          yield* statusIs(search, isReady);
          {
            using db = new DatabaseSync(config.databasePath);
            db.exec(THYME_EDIT);
          }
          using writer = new DatabaseSync(config.searchIndex!.path);
          writer.exec("begin immediate");
          yield* connection.refresh;
          yield* statusIs(search, (state) => state._tag === "Incomplete");
          const found = yield* search.find(request("basil"));
          const status = yield* search.status;
          const [marks] = yield* search.marks({
            terms: parseSearch("basil", []).terms,
            units: [
              {
                kind: "annotation",
                itemID: 3000,
                key: "BAS03000",
                libraryID: 1,
              },
            ],
          });
          writer.exec("rollback");
          expect({ status, found: coverage(found), marks }).toEqual({
            status: { _tag: "Incomplete", problem: "database is locked" },
            found: {
              hits: BASIL,
              indexes: [
                ["items", UNAVAILABLE],
                ["units", UPDATING],
              ],
            },
            marks: {
              pageLabel: null,
              fields: [{ field: "comment", text: "thyme 3000", ranges: [] }],
            },
          });
        }).pipe(Effect.scoped),
      60_000,
    );

    it.effect.each(ERASED)(
      "finds the paper by its citation key and its other highlights in a Zotero file after Zotero erases %s",
      ([, keys, hits]) =>
        Effect.gen(function* () {
          const zotero = yield* Effect.acquireDisposable(
            Effect.sync(() =>
              openScenarioDatabase((sqlite) => sqlite, {
                storage: "temp-directory",
              }),
            ),
          );
          zotero.sqlite.exec(`pragma foreign_keys = on; ${HIGHLIGHTED_PDF}`);
          const { search, connection } = yield* openLocal({
            ...fileConfig(zotero.path, null),
            searchIndex: {
              library: FIXTURE_LIBRARY!,
              version: 1,
              path: join(zotero.path, "..", "search.sqlite"),
            },
          });
          yield* search.find(request("quintessence"));
          yield* statusIs(search, isReady);
          zotero.sqlite.exec(erase(keys));
          yield* connection.refresh;
          const found = yield* search.find(request("quintessence"));
          const again = yield* search.find(request("quintessence"));
          const cited = yield* search.search({
            libraryIDs: [1],
            query: "quint2024",
            limit: 5,
          });
          const answer = {
            hits,
            indexes: [
              ["items", READY_NOW],
              ["units", READY_NOW],
            ],
          };
          expect({
            found: summary(found),
            again: summary(again),
            cited: cited.map((hit) => hit.item.key),
          }).toEqual({ found: answer, again: answer, cited: ["PAPRHIGH"] });
        }).pipe(Effect.scoped),
      60_000,
    );

    it.effect(
      "reads the index again after the attach of the Zotero copy fails once",
      () =>
        Effect.gen(function* () {
          const { search } = yield* openLocal(localConfig("loaded"));
          yield* search.find(request("quillon"));
          yield* statusIs(search, isReady);
          using _failure = failingOnce("attach database");
          const failed = yield* search.find(request("quillon"));
          const found = yield* search.find(request("quillon"));
          expect({ failed: summary(failed), found: summary(found) }).toEqual({
            failed: {
              hits: [],
              indexes: [
                ["items", UNAVAILABLE],
                ["units", UNAVAILABLE],
              ],
            },
            found: {
              hits: QUILLON,
              indexes: [
                ["items", READY_NOW],
                ["units", READY_NOW],
              ],
            },
          });
        }).pipe(Effect.scoped),
      60_000,
    );

    it.effect(
      "answers a find that a change of the search settings closes between two of its turns",
      () =>
        Effect.gen(function* () {
          const findWhileClosing = (turns: number) =>
            Effect.gen(function* () {
              const config = localConfig("loaded");
              const { search } = yield* openLocal(config);
              yield* search.find(request("quillon"));
              yield* statusIs(search, isReady);
              const [found] = yield* Effect.all(
                [
                  search.find(request("quillon")),
                  Effect.andThen(
                    Effect.replicateEffect(Effect.yieldNow, turns),
                    search.configure({
                      ...config,
                      searchIndex: {
                        ...config.searchIndex!,
                        path: `${config.searchIndex!.path}.moved`,
                      },
                    }),
                  ),
                ],
                { concurrency: "unbounded" },
              );
              return summary(found);
            }).pipe(Effect.scoped);
          const answers = new Map<string, ReturnType<typeof summary>>();
          for (let turns = 0; turns < 20; turns++) {
            const answer = yield* findWhileClosing(turns);
            answers.set(JSON.stringify(answer), answer);
            if (answer.hits.length === QUILLON.length) break;
          }
          expect([...answers.values()]).toEqual([
            {
              hits: [],
              indexes: [
                ["items", UNAVAILABLE],
                ["units", UNAVAILABLE],
              ],
            },
            {
              hits: QUILLON.filter((hit) => hit.startsWith("item ")),
              indexes: [
                ["items", READY_NOW],
                ["units", UNAVAILABLE],
              ],
            },
            {
              hits: QUILLON,
              indexes: [
                ["items", READY_NOW],
                ["units", READY_NOW],
              ],
            },
          ]);
        }),
      120_000,
    );
  },
);

const HIT_CASES: readonly (readonly [
  string,
  HitCondition,
  readonly string[],
])[] = [
  [
    "an annotation of a color",
    { colors: ["#ff6666"], notColors: [], tags: [], notTags: [] },
    ["annotation QTEXT222"],
  ],
  [
    "no annotation of a color",
    { colors: null, notColors: ["#ff6666"], tags: [], notTags: [] },
    QUILLON.filter((hit) => hit !== "annotation QTEXT222"),
  ],
  [
    "a tag of the hit",
    { colors: null, notColors: [], tags: [["theory"]], notTags: [] },
    ["item TWINKEY1", "annotation QCMNT222", "note QNOTE222"],
  ],
  [
    "a tag of the paper",
    { colors: null, notColors: [], tags: [["paper-wide"]], notTags: [] },
    ["annotation QCMNT222", "annotation QTEXT222", "note QNOTE222"],
  ],
  [
    "a tag of each set, by its exact name",
    {
      colors: null,
      notColors: [],
      tags: [["Theory", "theory"], ["paper-wide"]],
      notTags: [],
    },
    ["annotation QCMNT222", "note QNOTE222"],
  ],
  [
    "no exact name of a tag",
    { colors: null, notColors: [], tags: [["Theory"]], notTags: [] },
    [],
  ],
  [
    "no excluded tag on the hit or its paper",
    {
      colors: null,
      notColors: [],
      tags: [],
      notTags: ["theory", "paper-wide"],
    },
    ["item ZQUILL22", "item TWINKEY2", "abstract GAZZZZZ2"],
  ],
  [
    "a color and a tag of the paper on one annotation",
    {
      colors: ["#ff6666"],
      notColors: [],
      tags: [["paper-wide"]],
      notTags: [],
    },
    ["annotation QTEXT222"],
  ],
  [
    "a tag of the attachment of the hit",
    { colors: null, notColors: [], tags: [["pdf-wide"]], notTags: [] },
    ["annotation QCMNT222", "annotation QTEXT222"],
  ],
  [
    "no tag of the attachment of the hit",
    { colors: null, notColors: [], tags: [], notTags: ["pdf-wide"] },
    QUILLON.filter(
      (hit) => hit !== "annotation QCMNT222" && hit !== "annotation QTEXT222",
    ),
  ],
];

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the hit condition of a search${skip}`,
  () => {
    it.effect.each(HIT_CASES)(
      "keeps the hits of both indexes in one index file that pass it: %s",
      ([, hit, expected]) =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const found = yield* find(index.db, "quillon", { hit });
          expect(summary(found).hits).toEqual(expected);
        }),
    );

    it.effect(
      "keeps the same hits on the index of the local Zotero database, which reads the tags and the colors of the attached copy",
      () =>
        Effect.gen(function* () {
          const local = yield* ItemSearch;
          const ready = (hit: HitCondition) =>
            Effect.gen(function* () {
              for (;;) {
                const found = yield* local.find(request("quillon", { hit }));
                if (
                  found.indexes.every(
                    ({ state }) => state._tag === "Ready" && !state.updating,
                  )
                )
                  return summary(found).hits;
                yield* TestClock.withLive(Effect.sleep("5 millis"));
              }
            });
          const answers: [string, readonly string[]][] = [];
          for (const [name, hit] of HIT_CASES)
            answers.push([name, yield* ready(hit)]);
          expect(answers).toEqual(
            HIT_CASES.map(([name, , expected]) => [name, expected]),
          );
        }).pipe(Effect.provide(localLayer(localConfig("loaded")))),
      60_000,
    );

    it.effect.each(HIT_CASES)(
      "keeps the hits that pass it in each read below the window: %s",
      ([, hit, expected]) =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          let found = yield* find(index.db, "quillon", { hit, window: 1 });
          const reads = [found];
          while (found.next !== null && reads.length < 10) {
            found = yield* find(index.db, "quillon", {
              hit,
              window: 1,
              cursor: found.next,
            });
            reads.push(found);
          }
          expect({
            readsBelow: reads.length > 1,
            hits: reads.flatMap((read) => summary(read).hits).toSorted(),
          }).toEqual({ readsBelow: true, hits: expected.toSorted() });
        }),
    );

    it.effect.each([HIT_CASES[2]!, HIT_CASES[6]!])(
      "keeps the hits that pass it in the read above the top of the first window, after an update moved a unit there: %s",
      ([, hit, expected]) =>
        Effect.gen(function* () {
          const config = localConfig("loaded");
          const { search, connection } = yield* openLocal(config, {
            unitWindow: 1,
          });
          yield* search.find(request("quillon"));
          yield* statusIs(search, isReady);
          let found = yield* search.find(request("quillon", { hit }));
          const reads = [found];
          {
            using db = new DatabaseSync(config.databasePath);
            db.exec(QUILLON_EDIT);
          }
          yield* connection.refresh;
          while (found.next !== null && reads.length < 10) {
            found = yield* search.findNext(
              request("quillon", { hit }),
              found.next,
            );
            reads.push(found);
          }
          expect(
            reads.flatMap((read) => summary(read).hits).toSorted(),
          ).toEqual(expected.toSorted());
        }).pipe(Effect.scoped),
      60_000,
    );

    it.effect(
      "reads the units of a set in turns of 100 papers, and the matches of all of them in one turn when their unit IDs are near",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const turns = (papers: number) => {
            let count = 0;
            return Effect.map(
              findUnits(
                (f) => {
                  count++;
                  return read(index.db, f);
                },
                {
                  ...request("quillon", { kinds: ["annotation"] }),
                  within: Array.from({ length: papers }, (_, at) => at + 1),
                },
                { items: READY, unitsUpdating: false },
              ),
              () => count,
            );
          };
          const one = yield* turns(100);
          const three = yield* turns(201);
          expect(three - one).toBe(2);
        }),
    );

    it.effect("reads the window, not the set, from an index that builds", () =>
      Effect.gen(function* () {
        using index = indexedFile(SEED);
        index.sqlite.exec(
          "insert into unitIndexMeta (key, value) values ('cursor', 1)",
        );
        const { indexes } = yield* findUnits(
          (f) => read(index.db, f),
          { ...request("quillon"), within: [2] },
          { items: READY, unitsUpdating: false, window: 1 },
        );
        expect(indexes.at(-1)).toMatchObject({
          state: { _tag: "Building" },
          cut: true,
        });
      }),
    );

    it.effect(
      "gives no papers for a name in a script that the index can join to the other part",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const papers = yield* namedPapers(
            (f) => read(index.db, f),
            { libraryID: 1, names: ["\u{930}\u{93e}\u{92e}"] },
            { items: READY },
          );
          expect(papers).toBeNull();
        }),
    );

    it.effect(
      "tests the hit condition in the turns that join the window to its units",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const reads = (hit: HitCondition | undefined) => {
            let count = 0;
            return Effect.map(
              findUnits(
                (f) => {
                  count++;
                  return read(index.db, f);
                },
                request("quillon", { ...(hit && { hit }) }),
                { items: READY, unitsUpdating: false, rowsPerTurn: 1 },
              ),
              () => count,
            );
          };
          const plain = yield* reads(undefined);
          const tested = yield* reads(HIT_CASES[2]![1]);
          expect(tested).toBe(plain);
        }),
    );
  },
);
