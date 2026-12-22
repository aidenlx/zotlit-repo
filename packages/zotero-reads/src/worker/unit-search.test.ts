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
  readonly layers: () => {
    readonly itemSearch: Layer.Layer<ItemSearch, never, Connection>;
    readonly connection: Layer.Layer<Connection | FileSystem.FileSystem>;
  };
}

const SOURCES: readonly UnitSource[] = [
  {
    name: "the local Zotero database",
    layers: () => {
      const config = localFile();
      return {
        itemSearch: layerLocalItemSearch(config),
        connection: layerSource({ initial: config }).pipe(
          Layer.provideMerge(NodeFileSystem.layer),
        ),
      };
    },
  },
  {
    name: "the online library on node:sqlite",
    layers: () => ({
      itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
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
    layers: () => ({
      itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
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

const unitReads = (source: UnitSource) => {
  const { itemSearch, connection } = source.layers();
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

const unitsIn = (db: ZoteroDatabase, query: string, options?: UnitQuery) =>
  searchUnits((f) => Effect.sync(() => f(db)), unitRequest(query, options));

describe.skipIf(LIBRARY === null)(
  `the unit search of one index file${skip}`,
  () => {
    it.effect(
      "answers that the units build, and searches nothing, for a unit index of another tokenizer",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          index.sqlite.exec(
            "update unitIndexMeta set value = 2 where key = 'tokenizer'",
          );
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
    ] as const)("gives no hit for a unit whose item %s", ([, change]) =>
      Effect.gen(function* () {
        using index = indexedFile(SEED);
        index.sqlite.exec(change);
        const answer = yield* unitsIn(index.db, "zephyr");
        expect(unitKeys(answer)).toEqual([]);
      }),
    );

    it.effect(
      "gives no hit for a child note that is a standalone note now",
      () =>
        Effect.gen(function* () {
          using index = indexedFile(SEED);
          index.sqlite.exec(
            "update itemNotes set parentItemID = null where itemID = 301",
          );
          const answer = yield* unitsIn(index.db, "wharfage");
          expect(unitKeys(answer)).toEqual([]);
        }),
    );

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
