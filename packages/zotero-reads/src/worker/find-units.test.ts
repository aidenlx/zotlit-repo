import type { SearchIndexState } from "#contract/rpc.ts";
import type { LocalItemSearchOptions } from "#desktop/local-search.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import {
  insideMatch,
  insideUnits,
  UNIT_TEXTS,
  unitQuery,
  unitTokens,
} from "@zotlit/db/search";
import { MOBILE_TEXT_START, textLengths } from "@zotlit/db/search/limits";
import type {
  FoundUnits,
  HitCondition,
  NewestPapersRequest,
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
import {
  findUnits,
  markUnits,
  namedPapers,
  newestPapers,
} from "./unit-search.ts";

import {
  FIXTURE_LIBRARY,
  indexedFile,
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
const ABSTRACT_FIELD = 20;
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
  readonly insideHits?: SearchRequest["insideHits"];
}

const request = (
  search: string,
  { kinds = SEARCH_KINDS, libraryIDs = [1], hit, insideHits }: Find = {},
): SearchRequest => ({
  terms: parseSearch(search, []).terms,
  kinds,
  libraryIDs,
  hit: hit ?? null,
  ...(insideHits && { insideHits }),
});

const find = (db: ZoteroDatabase, search: string, options: Find = {}) =>
  findUnits((f) => read(db, f), request(search, options), {
    items: options.items ?? READY,
    unitsUpdating: false,
    ...(options.textStart !== undefined && { textStart: options.textStart }),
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

describe.skipIf(FIXTURE_LIBRARY === null)(`a short word${skip}`, () => {
  const areShort = (db: ZoteroDatabase, words: readonly string[]) => {
    const tokens = unitTokens(db, words);
    return words.map(
      (text, at) =>
        unitQuery([[{ text, quoted: false, excluded: false }]], [tokens[at]!], {
          lengths: textLengths(MOBILE_TEXT_START),
        })?.hasShortWord,
    );
  };

  it("has a short last part, in a script with spaces between words", () => {
    using index = indexedFile("");
    const short = {
      par: true,
      研究: false,
      コピー: false,
      ｺﾋﾟｰ: false,
      연구: false,
      วิจัย: false,
      iPhoneケース: false,
      ビタミンC: true,
    };
    const words = Object.keys(short);
    const found = areShort(index.db, words);
    expect(
      Object.fromEntries(words.map((word, at) => [word, found[at]])),
    ).toEqual(short);
  });

  it("is never one of the characters that the Search Tokenizer makes a token each", () => {
    using index = indexedFile("");
    const words = Array.from({ length: 0x11_00_00 }, (_, code) => code)
      .filter((code) => code < 0xd8_00 || code > 0xdf_ff)
      .map((code) => String.fromCodePoint(code))
      .filter((character) => /[\p{L}\p{M}\p{N}]/u.test(character));
    const whole = unitTokens(index.db, words).map(
      (tokens, at) => tokens.length === 1 && tokens[0]![0] === words[at],
    );
    const terms = words.filter((_, at) => whole[at]);
    const short = areShort(index.db, terms);
    const split = unitTokens(
      index.db,
      terms.map((term) => term + term),
    ).map((tokens) => tokens.length === 2);
    expect(terms.filter((_, at) => short[at] === split[at])).toEqual([]);
  });
});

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

    it.effect("finds no paper by a key in quotes", () =>
      Effect.gen(function* () {
        using index = indexedFile(SEED);
        const bare = yield* keys(index.db, "TWINKEY1");
        const quoted = yield* keys(index.db, '"TWINKEY1"');
        expect({ bare, quoted }).toEqual({ bare: ["TWINKEY1"], quoted: [] });
      }),
    );

    it.effect(
      "gives a paper with the whole word first, also when it is older than the window",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(`${SEED}
            insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
              (12, 1, ${ADDED}, ${ADDED}, 1, 'WHQLE222'), (13, 1, ${ADDED}, ${ADDED}, 1, 'LNGER222');
            insert into itemDataValues (valueID, value) values (9110, 'Voyage to Vo'), (9111, 'Volcano maps');
            insert into itemData (itemID, fieldID, valueID) values (12, ${TITLE_FIELD}, 9110), (13, ${TITLE_FIELD}, 9111);`);
          const { hits } = yield* find(index.db, "vo", {
            kinds: ["item"],
            window: 1,
          });
          expect(hits.map(({ key }) => key)).toEqual(["WHQLE222", "LNGER222"]);
        }),
    );

    it.effect(
      "reads the matches below the cursor of each index, one window of matches of each index in a read, and gives the cursor of the next read",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          let found = yield* find(index.db, "quillon", { window: 1 });
          const reads = [found];
          for (
            let turn = 0;
            (found.next ?? null) !== null && turn < 10;
            turn++
          ) {
            found = yield* find(index.db, "quillon", {
              window: 1,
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
            reads: 4,
            most: 2,
            hits: QUILLON.toSorted(),
            last: {
              items: { index: "items", state: READY, cut: false },
              units: { index: "units", state: READY, cut: false },
            },
          });
        }),
    );

    it.effect(
      "answers that the units build, with the hits of the units that exist, and gives the state of the item index that it is given",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          index.sqlite
            .exec(`delete from unitIndex where rowid in (select itemID from unitIndexUnits where itemID > 201);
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

    it.effect.each([
      [
        "of another tokenizer",
        "update unitIndexMeta set value = 2 where key = 'tokenizer'",
      ],
      [
        "that is missing",
        "drop table unitIndex; drop table unitIndexUnits; drop table unitIndexMeta",
      ],
    ] as const)(
      "answers that the units build, and reads no unit, from a unit index %s",
      ([, change]) =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          index.sqlite.exec(change);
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
      "matches a start in a text from the least length of the host, and a start in a paper from one letter",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const found = (search: string, options: Find = {}) =>
            Effect.map(find(index.db, search, options), ({ hits }) =>
              hits.map(({ key }) => key),
            );
          const mobile = { textStart: MOBILE_TEXT_START };
          const { hits } = yield* find(index.db, "monri");
          const wordStartLetters = (search: string) =>
            Effect.map(find(index.db, search, mobile), ({ indexes }) =>
              indexes.map((coverage) => coverage.wordStartLetters),
            );
          const [marks] = yield* markUnits(
            (f) => read(index.db, f),
            { ...request("mon"), units: hits },
            mobile,
          );
          expect({
            desktop: yield* found("mon"),
            mobile: yield* found("mon", mobile),
            mobileLonger: yield* found("monr", mobile),
            mobileLeast: yield* wordStartLetters("mon"),
            mobileLongerLeast: yield* wordStartLetters("monr"),
            mobileMarks: marks!.fields.flatMap(({ ranges }) => ranges),
            mobilePaper: yield* found("q", mobile),
          }).toEqual({
            desktop: ["MEXACT22", "MLNGER22"],
            mobile: [],
            mobileLonger: ["MEXACT22", "MLNGER22"],
            mobileLeast: [undefined, MOBILE_TEXT_START],
            mobileLongerLeast: [undefined, undefined],
            mobileMarks: [],
            mobilePaper: ["TWINKEY1", "TWINKEY2", "ZQUILL22"],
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
        countRequest: Effect.void,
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
  },
);

const BASIL = 400;
const BASIL_IDS = Array.from({ length: BASIL }, (_, place) => 3000 + place);
const BASIL_SEED = `
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    ${BASIL_IDS.map((itemID) => `(${itemID}, 4, ${ADDED}, ${ADDED}, 1, 'BAS${String(itemID).padStart(5, "0")}')`).join(", ")};
  insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position) values
    ${BASIL_IDS.map((itemID) => `(${itemID}, ${PDF_OF_PAPER_1}, 1, '', 'basil ${itemID}', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}')`).join(", ")};`;

const zoteroSync = (itemIDs: readonly number[], change: string) => `begin;
  ${change};
  update libraries set clientVersion = clientVersion + 1 where libraryID = 1;
  update items set clientDateModified = '2002-01-01 00:00:00', synced = 0,
    clientVersion = (select clientVersion from libraries where libraryID = 1) where itemID in (${itemIDs.join(", ")});
  commit`;

const THYME_EDIT = zoteroSync(
  BASIL_IDS,
  "update itemAnnotations set comment = 'thyme ' || itemID where itemID >= 3000",
);

const QUILLON_EDIT = zoteroSync(
  [8, 201],
  `insert into itemDataValues (valueID, value) values (9200, 'Quillon twins of the long river towns, revised');
  update itemData set valueID = 9200 where itemID = 8 and fieldID = ${TITLE_FIELD};
  update itemAnnotations set comment = 'quillon notes kept again' where itemID = 201`,
);

const BASIL_SYNCS = [
  zoteroSync(
    [3000, 3001],
    "update itemAnnotations set comment = 'basil again' where itemID in (3000, 3001)",
  ),
  zoteroSync(
    [3002],
    "update itemAnnotations set color = '#ff6666' where itemID = 3002",
  ),
  zoteroSync(
    [2],
    `insert into itemDataValues (valueID, value) values (9300, 'basil in an abstract');
    update itemData set valueID = 9300 where itemID = 2 and fieldID = ${ABSTRACT_FIELD}`,
  ),
  zoteroSync(
    [245],
    "update itemNotes set note = '<p>basil in a note</p>' where itemID = 245",
  ),
  zoteroSync([], "delete from items where itemID in (3398, 3399)"),
  zoteroSync(
    [3400],
    `insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values (3400, 4, ${ADDED}, ${ADDED}, 1, 'BAS03400');
    insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position)
      select 3400, parentItemID, type, text, 'basil 3400', color, sortIndex, position from itemAnnotations where itemID = 3003`,
  ),
];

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
  [
    "the PDF with its highlights",
    ["PDF2HIGH", "ANN2HIG1", "ANN2HIG2"],
    ["item PAPRHIGH"],
  ],
];

const erase = (keys: readonly string[]) =>
  `delete from items where key in (${keys.map((key) => `'${key}'`).join(", ")});
  update libraries set clientVersion = clientVersion + 1 where libraryID = 1`;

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
      Stream.filter(
        (event) => event._tag === "search-index" && wanted(event.state),
      ),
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
      "gives a unit and an item that an update changed between two reads",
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
      "gives the passages of a new index after Zotero edits, deletes and adds annotations, an abstract and a note",
      () =>
        Effect.gen(function* () {
          const synced = localConfig("loaded", BASIL_SEED);
          const answer = (search: ItemSearch["Service"]) =>
            Effect.gen(function* () {
              yield* search.find(request("basil"));
              yield* statusIs(search, isReady);
              return yield* search.find(request("basil"));
            });
          const { search, connection } = yield* openLocal(synced, {
            unitWindow: 50,
          });
          yield* answer(search);
          for (const sync of BASIL_SYNCS) {
            {
              using db = new DatabaseSync(synced.databasePath);
              db.exec(sync);
            }
            yield* connection.refresh;
            yield* answer(search);
          }
          const fresh = yield* openLocal(
            {
              ...synced,
              searchIndex: {
                ...synced.searchIndex!,
                path: `${synced.searchIndex!.path}.new`,
              },
            },
            { unitWindow: 50 },
          );
          const expected = yield* answer(fresh.search);
          expect(expected.hits).toHaveLength(50);
          expect(expected.hits.map(({ key }) => key)).toContain("BAS03400");
          expect((yield* answer(search)).hits).toEqual(expected.hits);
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
    "a tag of the attachment of the hit",
    { colors: null, notColors: [], tags: [["pdf-wide"]], notTags: [] },
    ["annotation QCMNT222", "annotation QTEXT222"],
  ],
  [
    "no excluded tag on the attachment of the hit",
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
      "gives the papers of every Library that changed last or came last, and none while the index updates",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(`${SEED}
            update items set dateModified = '2030-01-01 00:00:00' where itemID in (8, 10);
            update items set dateModified = '2031-01-01 00:00:00' where itemID in (9, 11);
            update items set dateAdded = '2032-01-01 00:00:00' where itemID in (10, 242);`);
          const newest = (
            updating: boolean,
            field: NewestPapersRequest["field"] = "dateModified",
          ) =>
            newestPapers(
              (f) => read(index.db, f),
              { field, limit: 3 },
              { items: { _tag: "Ready", updating } },
            );
          expect((yield* newest(false))?.map(({ itemID }) => itemID)).toEqual([
            11, 9, 8,
          ]);
          expect(
            (yield* newest(false, "dateAdded"))?.map(({ itemID }) => itemID),
          ).toEqual([242, 10, 2]);
          const updating = yield* newest(true);
          expect(updating).toBeNull();
        }),
    );
  },
);

/** A title with a longer word that holds "figu" inside, beside two annotations with a word that starts with it. */
const INSIDE_SEED = `${SEED}
  update itemDataValues set value = 'Prefigured speech' where valueID = 9102;`;

const SHORT_WORD_SEED = `${SEED}
  update itemDataValues set value = 'Behaviour of rivers' where valueID = 9102;
  update itemAnnotations set comment = 'to behave' where itemID = 243;
  update itemAnnotations set comment = 'the BEH score' where itemID = 244;`;

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the hits by letters inside a word${skip}`,
  () => {
    const answer = ({ hits, indexes }: FoundUnits) => ({
      hits: hits.map(
        ({ kind, key, inside }) => `${kind} ${key}${inside ? " inside" : ""}`,
      ),
      cut: indexes.map(({ cut }) => cut),
    });
    const answerOf = (db: ZoteroDatabase, search: string, options?: Find) =>
      Effect.map(find(db, search, options), (found) => answer(found));

    it.effect(
      "come after each hit by a word or the start of a word, and in the order of the kinds",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(INSIDE_SEED);
          expect({
            mixed: yield* answerOf(index.db, "figu"),
            each: yield* answerOf(index.db, "uillon"),
          }).toEqual({
            mixed: {
              hits: [
                "annotation FIGDRAW2",
                "annotation FIGMARG2",
                "item FIGURES2 inside",
              ],
              cut: [false, false],
            },
            each: {
              hits: [
                "item TWINKEY1 inside",
                "item TWINKEY2 inside",
                "item ZQUILL22 inside",
                ...QUILLON.slice(3).map((hit) => `${hit} inside`),
              ],
              cut: [false, false],
            },
          });
        }),
    );

    it.effect(
      "fill the room that the other hits leave in the window, after the conditions of the search, and say cut past it",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(INSIDE_SEED);
          expect({
            full: yield* answerOf(index.db, "uillon", { window: 2 }),
            colored: yield* answerOf(index.db, "uillon", {
              window: 1,
              hit: {
                colors: ["#ff6666"],
                notColors: [],
                tags: [],
                notTags: [],
              },
            }),
          }).toEqual({
            full: {
              hits: [
                "item TWINKEY1 inside",
                "item ZQUILL22 inside",
                "annotation QTEXT222 inside",
                "note QNOTE222 inside",
              ],
              cut: [true, true],
            },
            colored: {
              hits: ["annotation QTEXT222 inside"],
              cut: [false, false],
            },
          });
        }),
    );

    it.effect(
      "wait for the last window of each index, and until then each index says cut",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(INSIDE_SEED);
          const first = yield* find(index.db, "figu", { window: 1 });
          const last = yield* find(index.db, "figu", {
            window: 1,
            cursor: first.next!,
          });
          expect([first, last].map(answer)).toEqual([
            { hits: ["annotation FIGDRAW2"], cut: [true, true] },
            {
              hits: ["annotation FIGMARG2", "item FIGURES2 inside"],
              cut: [false, false],
            },
          ]);
        }),
    );

    it.effect(
      "stay out of a request that leaves them out, whose hits start the whole answer, and each index that can have some says so",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(INSIDE_SEED);
          const first = (search: string) =>
            Effect.map(
              find(index.db, search, { insideHits: "leave-out" }),
              (found) => ({
                ...answer(found),
                leftOut: found.indexes.map(
                  ({ insideLeftOut }) => insideLeftOut === true,
                ),
              }),
            );
          const whole = yield* answerOf(index.db, "figu");
          const part = yield* first("figu");
          expect(part).toEqual({
            hits: ["annotation FIGDRAW2", "annotation FIGMARG2"],
            cut: [false, false],
            leftOut: [true, true],
          });
          expect(whole.hits.slice(0, part.hits.length)).toEqual(part.hits);
          expect((yield* first("fi")).leftOut).toEqual([false, false]);
        }),
    );

    it.effect(
      "are none in the papers of an index with no table of the word ends, and the answer is whole",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(INSIDE_SEED);
          index.sqlite.exec("drop table itemEnds");
          const found = yield* answerOf(index.db, "figu");
          expect(found).toEqual({
            hits: ["annotation FIGDRAW2", "annotation FIGMARG2"],
            cut: [false, false],
          });
        }),
    );

    it.effect(
      "are found when each OR group also has a term that matches whole words only",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(INSIDE_SEED);
          const found = yield* answerOf(
            index.db,
            '("speech" OR uillon) (igured OR "zebra")',
          );
          expect(found).toEqual({
            hits: ["item FIGURES2 inside"],
            cut: [false, false],
          });
        }),
    );

    it.effect(
      "hold each short word of the search as a whole word or as the start of a word",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(INSIDE_SEED);
          expect({
            whole: yield* hitsOf(index.db, "igures in"),
            "a start of 3 letters": yield* hitsOf(index.db, "igures mar"),
            "2 letters of a start": yield* hitsOf(index.db, "igures ma"),
            "the end of a word": yield* hitsOf(index.db, 'igures "argin"'),
          }).toEqual({
            whole: [["annotation", "FIGMARG2", 1]],
            "a start of 3 letters": [["annotation", "FIGMARG2", 1]],
            "2 letters of a start": [],
            "the end of a word": [],
          });
        }),
    );

    it.effect(
      "are the same from the ends table alone as from it and the word index",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(INSIDE_SEED);
          const lengths = textLengths(MOBILE_TEXT_START);
          const rows = (
            search: string,
            texts: Parameters<typeof insideMatch>[1],
          ) =>
            read(index.db, (db) => {
              const { terms } = parseSearch(search, []);
              const tokens = unitTokens(
                db,
                terms.flat().map(({ text }) => text),
              );
              const match = insideMatch(
                unitQuery(terms, tokens, { lengths })!,
                texts,
              )!;
              const units = insideUnits(db, match, {
                kinds: ["annotation", "abstract", "note"],
                within: undefined,
                libraryIDs: [1, 2],
                hit: null,
                limit: 500,
              });
              return { words: match.words, keys: units.map(({ key }) => key) };
            });
          const found: string[] = [];
          for (const inside of ["igures", "uillon", "argin", "eading"])
            for (const others of [
              "in",
              "a",
              "to",
              '"the"',
              "in the",
              "in -a",
            ]) {
              const search = `${inside} ${others}`;
              const one = yield* rows(search, UNIT_TEXTS);
              const two = yield* rows(search, {
                ...UNIT_TEXTS,
                endsColumns: [],
              });
              expect(one, search).toEqual({ words: null, keys: two.keys });
              expect(two.words, search).not.toBeNull();
              found.push(...one.keys);
            }
          expect(new Set(found)).toEqual(
            new Set(["FIGMARG2", "FIGDRAW2", "QNOTE222"]),
          );
        }),
    );

    it.effect("are none across the end of one field and the next", () =>
      Effect.gen(function* () {
        using index = indexedFile(`${SEED}
          update itemAnnotations set text = 'harbour charts', comment = 'tidal notes' where itemID = 244;`);
        expect({
          fieldsOfPaper: yield* hitsOf(index.db, "iasesam"),
          fieldsOfAnnotation: yield* hitsOf(index.db, "artstid"),
        }).toEqual({ fieldsOfPaper: [], fieldsOfAnnotation: [] });
      }),
    );
  },
);

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the order of a search of one short word${skip}`,
  () => {
    it.effect(
      "puts each hit with the whole word before a paper with only a longer word, and keeps the kinds in order from 4 letters",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SHORT_WORD_SEED);
          const found = (search: string) =>
            Effect.map(find(index.db, search), (units) => summary(units).hits);
          expect({
            short: yield* found("beh"),
            longer: yield* found("beha"),
          }).toEqual({
            short: [
              "annotation FIGDRAW2",
              "item FIGURES2",
              "annotation FIGMARG2",
            ],
            longer: ["item FIGURES2", "annotation FIGMARG2"],
          });
        }),
    );
  },
);
