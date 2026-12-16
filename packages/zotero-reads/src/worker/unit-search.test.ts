import type { UnitQuery } from "#__fixtures__/unit-library.ts";
import type { ZoteroReadsClient } from "#contract/rpc.ts";
import type { UnitKind } from "#contract/unit-search.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it, layer } from "@effect/vitest";
import type { FileSystem } from "effect";
import { Context, Effect, Layer, Stream } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import {
  UNIT_INDEX_VERSION,
  unitQuery,
  unitTermText,
  unitTokens,
} from "@zotlit/db/search";
import { UNIT_PREFIX_CHARACTERS } from "@zotlit/db/search/limits";
import { SEARCH_KINDS } from "@zotlit/item-query";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { parseSearch } from "@zotlit/shared/search-string";

import type { Connection } from "./connection.ts";
import type { QueryJobRunner } from "./handlers.ts";
import { makeInProcessClient } from "./in-process.ts";
import type { ItemSearch } from "./item-search.ts";
import { layerFullTextItemSearch } from "./item-search.ts";
import { layerAbsentFileSystem } from "./serve-web-api.ts";
import { searchUnits } from "./unit-search.ts";

import { indexedFile } from "#__fixtures__/full-text-search.ts";
import { fileConfig } from "#__fixtures__/in-process.ts";
import {
  MARKED_ANNOTATIONS_SEED,
  UNIT_LIBRARY_ITEMS,
  unitKeys,
  unitLibrarySeed,
  unitRequest,
  unitsBuilt,
} from "#__fixtures__/unit-library.ts";
import {
  mobileWebApiSource,
  nodeWebApiSource,
  seededApi,
} from "#__fixtures__/web-api.ts";
import { layerLocalItemSearch } from "#desktop/local-search.ts";
import { snapshotRevision } from "#desktop/snapshot-revision.ts";
import { layerSource } from "#desktop/source.ts";

const LIBRARY = hostLibrary();
const PREFIX = "ledgers".slice(0, UNIT_PREFIX_CHARACTERS);
const SEED = unitLibrarySeed();
const ACCOUNT = { userID: 42, username: "reader" } as const;
const directory = mkdtempSync(join(tmpdir(), "zotlit-unit-search-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const skip =
  LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

function localFile() {
  const databasePath = join(
    mkdtempSync(join(directory, "zotero-")),
    "zotero.sqlite",
  );
  using db = new DatabaseSync(databasePath);
  createFixtureSchema(db);
  db.exec(SEED);
  return {
    ...fileConfig(databasePath, null),
    searchIndex: {
      library: LIBRARY!,
      version: 1,
      path: join(databasePath, "..", "search.sqlite"),
    },
  };
}

interface UnitSource {
  readonly name: string;
  readonly layers: (unitWindow?: number) => {
    readonly itemSearch: Layer.Layer<ItemSearch, never, Connection>;
    readonly connection: Layer.Layer<Connection | FileSystem.FileSystem>;
  };
}

const SOURCES: readonly UnitSource[] = [
  {
    name: "the local Zotero database",
    layers: (unitWindow) => {
      const config = localFile();
      return {
        itemSearch: layerLocalItemSearch(config, { unitWindow }),
        connection: layerSource({ initial: config }).pipe(
          Layer.provideMerge(NodeFileSystem.layer),
        ),
      };
    },
  },
  {
    name: "the online library on node:sqlite",
    layers: (unitWindow) => ({
      itemSearch: layerFullTextItemSearch({ slipTerms: 8, unitWindow }),
      connection: Layer.merge(
        nodeWebApiSource(seededApi(SEED, ACCOUNT), {
          directory: mkdtempSync(join(directory, "node-")),
          searchTokenizer: { library: LIBRARY!, version: 1 },
        }),
        layerAbsentFileSystem,
      ),
    }),
  },
  {
    name: "the online library on the SQLite Engine",
    layers: (unitWindow) => ({
      itemSearch: layerFullTextItemSearch({ slipTerms: 8, unitWindow }),
      connection: Layer.merge(
        mobileWebApiSource(seededApi(SEED, ACCOUNT)),
        layerAbsentFileSystem,
      ),
    }),
  },
];

class UnitReads extends Context.Service<UnitReads, ZoteroReadsClient>()(
  "zotlit/zotero-reads/UnitReads",
) {}

const findJobs: QueryJobRunner = {
  run: (job, { search }) =>
    Effect.map(
      search!.find({
        terms: parseSearch(job.command, []).terms,
        kinds: SEARCH_KINDS,
        libraryIDs: [1, 2],
        hit: null,
      }),
      ({ hits, indexes }) => ({
        command: job.command,
        hits: hits.map(({ kind, key, libraryID }) => [kind, key, libraryID]),
        indexes,
      }),
    ),
  answer: () => Stream.empty,
  cancelled: (job) => ({ command: job.command }),
};

const unitReads = (source: UnitSource, unitWindow?: number) => {
  const { itemSearch, connection } = source.layers(unitWindow);
  return Layer.effect(UnitReads)(
    Effect.tap(
      makeInProcessClient({
        snapshotRevision,
        itemSearch,
        queryJobs: findJobs,
      }),
      unitsBuilt,
    ),
  ).pipe(Layer.provide(connection));
};

const units = (query: string, options?: UnitQuery) =>
  Effect.flatMap(Effect.service(UnitReads), (reads) =>
    reads.SearchUnits(unitRequest(query, options)),
  );

const keyed = (query: string, options?: UnitQuery) =>
  Effect.map(units(query, options), (answer) => unitKeys(answer));

for (const source of SOURCES)
  describe.skipIf(LIBRARY === null)(
    `the unit search of ${source.name}${skip}`,
    () => {
      layer(unitReads(source), { timeout: 60_000 })((it) => {
        it.effect(
          "ranks the comment above the same words in the text, and the text above the abstract",
          () =>
            Effect.gen(function* () {
              const answer = yield* units("quillon");
              expect(answer.hits.map(({ kind, key }) => [kind, key])).toEqual([
                ["annotation", "QCMNT222"],
                ["annotation", "QTEXT222"],
                ["abstract", "GAZZZZZ2"],
              ]);
              const [comment, text, abstract] = answer.hits.map(
                (hit) => hit.score,
              );
              expect(comment).toBeGreaterThan(text!);
              expect(text).toBeGreaterThan(abstract!);
              expect(answer.hits[2]!.parentItemID).toBe(answer.hits[2]!.itemID);
              expect(answer).toMatchObject({
                state: { _tag: "Ready" },
                cut: false,
              });
            }),
        );

        it.effect(
          "ranks a unit with the exact word above a unit with a longer word of the prefix",
          () =>
            Effect.map(keyed("monri"), (found) =>
              expect(found).toEqual(["MEXACT22", "MLNGER22"]),
            ),
        );

        it.effect(
          "matches a CJK run as a phrase, and gives its range in the abstract",
          () =>
            Effect.gen(function* () {
              const found = yield* units("研究方法");
              const reversed = yield* keyed("方法研究");
              expect(
                found.hits.map(({ key, ranges }) => [key, ranges]),
              ).toEqual([["GAZZZZZ3", { abstract: [[0, 4]] }]]);
              expect(reversed).toEqual([]);
            }),
        );

        it.effect(
          "matches a quoted phrase only where its words stand together",
          () =>
            Effect.gen(function* () {
              const quoted = yield* keyed('"river towns"');
              const words = yield* keyed("river towns");
              expect(quoted).toEqual(["GAZZZZZ4"]);
              expect(words.toSorted()).toEqual(["GAZZZZZ4", "RIVER222"]);
            }),
        );

        it.effect(
          "matches the last unquoted word as a prefix from its prefix length, and as the exact word below it or when it is quoted",
          () =>
            Effect.gen(function* () {
              const prefix = yield* keyed(PREFIX);
              const short = yield* keyed(PREFIX.slice(0, -1));
              const quoted = yield* keyed(`"${PREFIX}"`);
              expect({ prefix, short, quoted }).toEqual({
                prefix: ["GAZZZZZ4"],
                short: [],
                quoted: [],
              });
            }),
        );

        it.effect(
          "removes the units of an excluded word, and gives no hit for excluded words alone",
          () =>
            Effect.gen(function* () {
              const excluded = yield* keyed("river -ledgers");
              const alone = yield* units("-river");
              expect(excluded).toEqual(["RIVER222"]);
              expect(alone).toMatchObject({ hits: [], cut: false });
            }),
        );

        it.effect(
          "gives no hit for a term of punctuation alone, and finds C++ by its letter",
          () =>
            Effect.gen(function* () {
              const punctuation = yield* keyed("++");
              const language = yield* keyed("C++");
              expect({ punctuation, language }).toEqual({
                punctuation: [],
                language: ["CPPANN22"],
              });
            }),
        );

        it.effect(
          "gives no hit for an annotation of a trashed PDF, of a trashed paper, or of a standalone PDF, nor for a library that the request does not name",
          () =>
            Effect.gen(function* () {
              const named = yield* keyed("zephyr");
              const none = yield* keyed("zephyr", { libraryIDs: [] });
              const group = yield* keyed("zephyr", { libraryIDs: [2] });
              const both = yield* keyed("zephyr", { libraryIDs: [2, 1] });
              expect({ named, none, group, both }).toEqual({
                named: ["ZEPKEPT2"],
                none: [],
                group: ["ZEPGRP22", "GRPPAPR2"],
                both: ["ZEPKEPT2", "ZEPGRP22", "GRPPAPR2"],
              });
            }),
        );

        it.effect(
          "finds a word of the text of a child note and gives its range in that text, and no word of a tag or of a link address",
          () =>
            Effect.gen(function* () {
              const dues = yield* units("dues quay");
              const address = yield* keyed("portolan");
              expect({
                dues: dues.hits.map(({ kind, key, ranges }) => [
                  kind,
                  key,
                  ranges,
                ]),
                address,
              }).toEqual({
                dues: [
                  [
                    "note",
                    "NOTEKEPT",
                    {
                      note: [
                        [17, 21],
                        [22, 26],
                      ],
                    },
                  ],
                ],
                address: [],
              });
            }),
        );

        it.effect(
          "gives no hit for a trashed note, a note of a trashed paper, a standalone note or the note of an attachment, nor for a library that the request does not name",
          () =>
            Effect.gen(function* () {
              const named = yield* keyed("wharfage");
              const group = yield* keyed("wharfage", { libraryIDs: [2] });
              expect({ named, group }).toEqual({
                named: ["NOTEKEPT"],
                group: ["NOTEGRP2"],
              });
            }),
        );

        it.effect(
          "reads further down the window when the best units are in the trash or in a library that the request does not name",
          () =>
            Effect.map(
              keyed("zephyr", { libraryIDs: [2], limit: 1 }),
              (found) => expect(found).toEqual(["ZEPGRP22"]),
            ),
        );

        it.effect(
          "limits the search to the columns of the kinds it names",
          () =>
            Effect.gen(function* () {
              const abstract = yield* keyed("quillon", { kinds: ["abstract"] });
              const annotation = yield* keyed("quillon", {
                kinds: ["annotation"],
              });
              const none = yield* keyed("quillon", { kinds: [] });
              const note = yield* keyed("wharfage", { kinds: ["note"] });
              const noNote = yield* keyed("wharfage", {
                kinds: ["annotation", "abstract"],
              });
              expect({ abstract, annotation, none, note, noNote }).toEqual({
                abstract: ["GAZZZZZ2"],
                annotation: ["QCMNT222", "QTEXT222"],
                none: [],
                note: ["NOTEKEPT"],
                noNote: [],
              });
            }),
        );

        it.effect(
          "gives the ranges of each word, and of a quoted phrase as one run",
          () =>
            Effect.gen(function* () {
              const words = yield* units("quillon notes", {
                kinds: ["annotation"],
              });
              const phrase = yield* units('"quillon notes"', {
                kinds: ["annotation"],
              });
              expect(
                words.hits.map(({ key, ranges }) => [key, ranges]),
              ).toEqual([
                [
                  "QCMNT222",
                  {
                    comment: [
                      [0, 7],
                      [8, 13],
                    ],
                  },
                ],
                [
                  "QTEXT222",
                  {
                    text: [
                      [0, 7],
                      [8, 13],
                    ],
                  },
                ],
              ]);
              expect(phrase.hits.map(({ ranges }) => ranges)).toEqual([
                { comment: [[0, 13]] },
                { text: [[0, 13]] },
              ]);
            }),
        );

        it.effect(
          "gives the query job a search port that finds the item records and the units in relevance order",
          () =>
            Effect.gen(function* () {
              const reads = yield* Effect.service(UnitReads);
              const harbour = yield* reads.ItemQuery({
                job: { id: "harbour", command: "harbour" },
              });
              const quillon = yield* reads.ItemQuery({
                job: { id: "quillon", command: "quillon" },
              });
              const ready = [
                {
                  index: "items",
                  state: { _tag: "Ready", updating: false },
                  cut: false,
                },
                {
                  index: "units",
                  state: { _tag: "Ready", updating: false },
                  cut: false,
                },
              ];
              expect({ harbour, quillon }).toEqual({
                harbour: {
                  command: "harbour",
                  hits: [
                    ["item", "GRPPAPR2", 2],
                    ["abstract", "GAZZZZZ4", 1],
                  ],
                  indexes: ready,
                },
                quillon: {
                  command: "quillon",
                  hits: [
                    ["annotation", "QCMNT222", 1],
                    ["annotation", "QTEXT222", 1],
                    ["abstract", "GAZZZZZ2", 1],
                  ],
                  indexes: ready,
                },
              });
            }),
        );

        it.effect(
          "gives at most the requested number of hits, best first",
          () =>
            Effect.map(units("kel", { limit: 2 }), (answer) =>
              expect(answer).toMatchObject({
                hits: [{ key: "KELA2222" }, { key: "KELB2222" }],
                cut: false,
              }),
            ),
        );
      });

      layer(unitReads(source, 3), { timeout: 60_000 })((it) => {
        it.effect(
          "ranks only the newest units of the window, and says that it cut the answer",
          () =>
            Effect.map(units("kel"), (answer) =>
              expect({ keys: unitKeys(answer), cut: answer.cut }).toEqual({
                keys: ["KELC2222", "KELD2222", "KELE2222"],
                cut: true,
              }),
            ),
        );
      });
    },
  );

const FUZZ_SEARCHES = 20_000;

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const choose = <A>(next: () => number, list: readonly A[]): A =>
  list[Math.floor(next() * list.length)]!;

const char = String.fromCodePoint;

const FUZZ_PIECES: readonly ((next: () => number) => string)[] = [
  (next) =>
    choose(next, [
      "quillon",
      "notes",
      "kel",
      "zephyr",
      "monri",
      "river",
      "towns",
      "ledgers",
      "wharfage",
      "dues",
    ]),
  (next) =>
    Array.from({ length: 1 + Math.floor(next() * 12) }, () =>
      choose(next, "abcdefghijklmnopqrstuvwxyz".split("")),
    ).join(""),
  (next) => choose(next, ['"', char(0x201c), char(0x201d), char(0xff02)]),
  () => "-",
  (next) => choose(next, "+*^():{}.,;!?/\\[]<>|&%$#@~=`'".split("")),
  () => "\0",
  (next) => choose(next, "研究方法の歴史東京大学".split("")),
  (next) =>
    choose(next, [
      char(0x1f600),
      char(0x1f9ea),
      char(0x1f469, 0x200d, 0x1f52c),
    ]),
  (next) => "kel ".repeat(1 + Math.floor(next() * 40)),
  (next) => "x".repeat(Math.floor(next() * 2000)),
  (next) =>
    choose(next, [" ", "\t", "\n", "\x85", "\xa0", char(0x3000), "\x1f"]),
  () => String.fromCharCode(0xd800),
  (next) =>
    choose(next, [
      "NEAR(",
      "OR",
      "AND",
      "NOT",
      "*",
      "^",
      "{text}:",
      "abstract :",
    ]),
];

const FUZZ_KINDS: readonly (readonly UnitKind[] | undefined)[] = [
  undefined,
  [],
  ["annotation"],
  ["abstract"],
  ["abstract", "annotation"],
  ["note"],
  ["note", "annotation"],
];

const FUZZ_LIBRARIES: readonly (readonly number[])[] = [[1], [1, 2], [2], []];

function fuzzSearch(next: () => number) {
  const pieces = Array.from({ length: Math.floor(next() * 12) }, () =>
    choose(next, FUZZ_PIECES)(next),
  );
  const kinds = choose(next, FUZZ_KINDS);
  return {
    terms: parseSearch(pieces.join(next() < 0.5 ? " " : ""), []).terms,
    libraryIDs: choose(next, FUZZ_LIBRARIES),
    limit: Math.floor(next() * 60),
    ...(kinds && { kinds }),
  };
}

const GROUP_TWIN_OF_ZEPKEPT2 = `
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
    values (300, 4, '2001-01-01 00:00:00', '2001-01-01 00:00:00', 2, 'ZEPKEPT2');
  insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position)
    values (300, 105, 1, '', 'zephyr kept', '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}');`;

const unitsIn = (db: ZoteroDatabase, query: string, options?: UnitQuery) =>
  searchUnits((f) => Effect.sync(() => f(db)), unitRequest(query, options));

describe.skipIf(LIBRARY === null)(
  `the unit search of one index file${skip}`,
  () => {
    it.effect(
      "gives the PDF of an annotation as its attachment and the live paper as its parent, and no attachment for an abstract or a note",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const annotation = yield* unitsIn(index.db, "zephyr");
          const abstract = yield* unitsIn(index.db, "quillon", {
            kinds: ["abstract"],
          });
          const note = yield* unitsIn(index.db, "dues");
          index.sqlite.exec(
            "update itemNotes set parentItemID = 2 where itemID = 301",
          );
          const moved = yield* unitsIn(index.db, "dues");
          expect(
            [
              ...annotation.hits,
              ...abstract.hits,
              ...note.hits,
              ...moved.hits,
            ].map(({ key, itemID, attachmentID, parentItemID }) => [
              key,
              itemID,
              attachmentID,
              parentItemID,
            ]),
          ).toEqual([
            ["ZEPKEPT2", 207, 101, 1],
            ["GAZZZZZ2", 2, null, 2],
            ["NOTEKEPT", 301, null, 1],
            ["NOTEKEPT", 301, null, 2],
          ]);
        }),
    );

    it.effect(
      "gives the ranges of only the text that the match rule accepts: the exact word of a term of 4 letters, and the longer words of the prefix term",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED + MARKED_ANNOTATIONS_SEED);
          const ranges = (query: string) =>
            Effect.map(
              unitsIn(index.db, query, { kinds: ["annotation"] }),
              (answer) => answer.hits.map(({ key, ranges }) => [key, ranges]),
            );
          expect({
            exact: yield* ranges("draw"),
            prefix: yield* ranges("drawi"),
          }).toEqual({
            exact: [["DRAWANN2", { comment: [[0, 4]] }]],
            prefix: [["DRAWANN2", { comment: [[22, 29]] }]],
          });
        }),
    );

    it.effect(
      "answers that the units build, with the items at or below the cursor, and hits from the units that exist",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          index.sqlite
            .exec(`delete from unitIndex where rowid in (select unitID from unitIndexUnits where itemID > 202);
        delete from unitIndexUnits where itemID > 202;
        insert into unitIndexMeta (key, value) values ('cursor', 202)`);
          const building = yield* unitsIn(index.db, "quillon");
          const unbuilt = yield* unitsIn(index.db, "kel");
          expect({ keys: unitKeys(building), state: building.state }).toEqual({
            keys: ["QCMNT222", "QTEXT222", "GAZZZZZ2"],
            state: { _tag: "Building", done: 14, total: UNIT_LIBRARY_ITEMS },
          });
          expect(unitKeys(unbuilt)).toEqual([]);
        }),
    );

    it.effect(
      "orders units of the same key and score by the place of their library in the request",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED + GROUP_TWIN_OF_ZEPKEPT2);
          const hits = (libraryIDs: readonly number[]) =>
            Effect.map(
              unitsIn(index.db, '"zephyr kept"', { libraryIDs }),
              (answer) => answer.hits,
            );
          const first = yield* hits([1, 2]);
          const second = yield* hits([2, 1]);
          expect(first[0]!.score).toBe(first[1]!.score);
          expect({
            first: first.map(({ key, libraryID }) => [key, libraryID]),
            second: second.map(({ key, libraryID }) => [key, libraryID]),
          }).toEqual({
            first: [
              ["ZEPKEPT2", 1],
              ["ZEPKEPT2", 2],
            ],
            second: [
              ["ZEPKEPT2", 2],
              ["ZEPKEPT2", 1],
            ],
          });
        }),
    );

    it.effect(
      "says that it cut the answer only when a match is older than the window",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const kel = (window: number) =>
            searchUnits(
              (f) => Effect.sync(() => f(index.db)),
              unitRequest("kel"),
              { window },
            );
          const all = yield* kel(5);
          const newest = yield* kel(4);
          expect({
            all: [all.hits.length, all.cut],
            newest: [newest.hits.length, newest.cut],
          }).toEqual({ all: [5, false], newest: [4, true] });
        }),
    );

    it.effect.each([
      [
        "of another version",
        `update unitIndexMeta set value = ${UNIT_INDEX_VERSION + 1} where key = 'version'`,
      ],
      [
        "of another tokenizer",
        "update unitIndexMeta set value = 2 where key = 'tokenizer'",
      ],
      ["that is missing", "drop table unitIndexMeta"],
    ] as const)(
      "answers that the units build, and searches nothing, for a unit index %s",
      ([, change]) =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          index.sqlite.exec(change);
          const answer = yield* unitsIn(index.db, "quillon");
          expect(answer).toEqual({
            hits: [],
            state: { _tag: "Building", done: 0, total: UNIT_LIBRARY_ITEMS },
            cut: false,
          });
        }),
    );

    it.effect.each([
      ["is gone", "delete from items where key = 'ZEPKEPT2'"],
      [
        "is in the trash",
        "insert into deletedItems (itemID) select itemID from items where key = 'ZEPKEPT2'",
      ],
      [
        "holds another key",
        "update items set key = 'ZEPMOVED' where key = 'ZEPKEPT2'",
      ],
    ] as const)("gives no hit for a unit whose item %s", ([, change]) =>
      Effect.gen(function* () {
        using index = indexedFile(SEED);
        index.sqlite.exec(change);
        const answer = yield* unitsIn(index.db, "zephyr");
        expect(unitKeys(answer)).toEqual([]);
      }),
    );

    it.effect.each([
      ["is in the trash", "insert into deletedItems (itemID) values (301)"],
      [
        "has its paper in the trash",
        "insert into deletedItems (itemID) values (1)",
      ],
      [
        "is a standalone note now",
        "update itemNotes set parentItemID = null where itemID = 301",
      ],
    ] as const)("gives no hit for a child note that %s", ([, change]) =>
      Effect.gen(function* () {
        using index = indexedFile(SEED);
        index.sqlite.exec(change);
        const answer = yield* unitsIn(index.db, "wharfage");
        expect(unitKeys(answer)).toEqual([]);
      }),
    );

    it("matches a last term of CJK characters as the exact phrase, because each CJK token has one character", () => {
      using index = indexedFile(SEED);
      const { terms } = unitRequest("研究方法");
      const tokens = unitTokens(index.db, terms.flat().map(unitTermText));
      expect(tokens[0]!.map(([token]) => token)).toEqual([
        "研",
        "究",
        "方",
        "法",
      ]);
      expect(unitQuery(terms, tokens)?.prefix).toBe(false);
    });

    it.effect(
      `answers ${FUZZ_SEARCHES} random search strings with no error`,
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          const next = mulberry32(1244);
          let found = 0;
          for (let search = 0; search < FUZZ_SEARCHES; search++) {
            const request = fuzzSearch(next);
            const answer = yield* searchUnits(
              (f) => Effect.sync(() => f(index.db)),
              request,
            );
            expect(answer.hits.length).toBeLessThanOrEqual(request.limit);
            found += answer.hits.length;
          }
          expect(found).toBeGreaterThan(0);
        }),
      120_000,
    );
  },
);
