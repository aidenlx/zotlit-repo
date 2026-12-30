import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import type { FileSystem } from "effect";
import { Effect, Layer } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import type { SearchKind } from "@zotlit/item-query";
import { SEARCH_KINDS } from "@zotlit/item-query";
import { cloneByCopy } from "@zotlit/obsidian-desktop/__fixtures__/clone-file.ts";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import type { Connection } from "./connection.ts";
import { read } from "./connection.ts";
import { makeInProcessClient } from "./in-process.ts";
import type { ItemSearch } from "./item-search.ts";
import { layerFullTextItemSearch } from "./item-search.ts";
import { layerAbsentFileSystem } from "./serve-web-api.ts";
import { findUnits } from "./unit-search.ts";

import {
  findIn,
  findJobs,
  findRequest,
  findsBuilt,
} from "#__fixtures__/find-jobs.ts";
import { indexedFile } from "#__fixtures__/full-text-search.ts";
import { fileConfig } from "#__fixtures__/in-process.ts";
import { unitLibrarySeed } from "#__fixtures__/unit-library.ts";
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
        connection: layerSource({ clone: cloneByCopy, initial: config }).pipe(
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

const READY = { _tag: "Ready", updating: false } as const;

describe.skipIf(LIBRARY === null)(
  `the search port of the query job${skip}`,
  () => {
    it.effect.each(SOURCES)(
      "finds the item records and the units in relevance order in $name",
      ({ layers }) =>
        Effect.gen(function* () {
          const { itemSearch, connection } = layers();
          const services = yield* Layer.build(connection);
          const reads = yield* makeInProcessClient({
            snapshotRevision,
            itemSearch,
            queryJobs: findJobs,
          }).pipe(Effect.provideContext(services));
          yield* findsBuilt(reads);
          const answer = (search: string) =>
            Effect.map(
              findIn(
                reads,
                findRequest(search, {
                  libraryIDs: [1, 2],
                  kinds: SEARCH_KINDS,
                }),
              ),
              ({ hits, indexes }) => ({
                hits: hits.map(({ kind, key, libraryID }) => [
                  kind,
                  key,
                  libraryID,
                ]),
                indexes,
              }),
            );
          const indexes = [
            { index: "items", state: READY, cut: false },
            { index: "units", state: READY, cut: false },
          ];
          expect({
            harbour: yield* answer("harbour"),
            quillon: yield* answer("quillon"),
          }).toEqual({
            harbour: {
              hits: [
                ["item", "GRPPAPR2", 2],
                ["abstract", "GAZZZZZ4", 1],
              ],
              indexes,
            },
            quillon: {
              hits: [
                ["annotation", "QCMNT222", 1],
                ["annotation", "QTEXT222", 1],
                ["abstract", "GAZZZZZ2", 1],
              ],
              indexes,
            },
          });
        }).pipe(Effect.scoped),
      60_000,
    );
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

const FUZZ_KINDS: readonly (readonly SearchKind[])[] = [
  SEARCH_KINDS,
  [],
  ["item"],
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
  return findRequest(pieces.join(next() < 0.5 ? " " : ""), {
    kinds: choose(next, FUZZ_KINDS),
    libraryIDs: choose(next, FUZZ_LIBRARIES),
  });
}

describe.skipIf(LIBRARY === null)(`the search of one index file${skip}`, () => {
  it.effect(
    `answers ${FUZZ_SEARCHES} random search strings from ready indexes`,
    () =>
      Effect.gen(function* () {
        using index = indexedFile(SEED);
        const next = mulberry32(1244);
        let found = 0;
        for (let search = 0; search < FUZZ_SEARCHES; search++) {
          const request = fuzzSearch(next);
          const { hits, indexes } = yield* findUnits(
            (f) => read(index.db, f),
            request,
            { items: READY, unitsUpdating: false },
          );
          expect(indexes.map(({ state }) => state)).toEqual(
            indexes.map(() => READY),
          );
          found += hits.length;
        }
        expect(found).toBeGreaterThan(0);
      }),
    120_000,
  );
});
