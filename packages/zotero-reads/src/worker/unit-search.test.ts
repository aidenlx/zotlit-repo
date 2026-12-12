import type { ZoteroReadsClient } from "#contract/rpc.ts";
import type { UnitKind, UnitSearchAnswer } from "#contract/unit-search.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it, layer } from "@effect/vitest";
import type { FileSystem } from "effect";
import { Context, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { connectClient } from "@zotlit/db/client/node";
import {
  followLocalSearchIndex,
  unitTokens,
  writeLocalSearchStep,
  writeLocalUnitStep,
} from "@zotlit/db/search";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { parseSearch } from "@zotlit/shared/search-string";

import type { Connection } from "./connection.ts";
import { makeInProcessClient } from "./in-process.ts";
import type { ItemSearch } from "./item-search.ts";
import { layerFullTextItemSearch } from "./item-search.ts";
import { layerAbsentFileSystem } from "./serve-web-api.ts";
import { searchUnits } from "./unit-search.ts";

import { searchSource } from "#__fixtures__/full-text-search.ts";
import { fileConfig } from "#__fixtures__/in-process.ts";
import { unitLibrarySeed } from "#__fixtures__/unit-library.ts";
import {
  mobileWebApiSource,
  nodeWebApiSource,
  seededApi,
} from "#__fixtures__/web-api.ts";
import { layerLocalItemSearch } from "#desktop/local-search.ts";
import { loadSearchTokenizer } from "#desktop/search-tokenizer.ts";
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

interface UnitQuery {
  readonly libraryIDs?: readonly number[];
  readonly limit?: number;
  readonly kinds?: readonly UnitKind[];
}

const request = (
  query: string,
  { libraryIDs = [1], limit = 50, kinds }: UnitQuery = {},
) => ({
  terms: parseSearch(query, []).terms,
  libraryIDs,
  limit,
  ...(kinds && { kinds }),
});

const keys = (answer: UnitSearchAnswer) => answer.hits.map((hit) => hit.key);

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

export const unitsBuilt = (reads: ZoteroReadsClient) =>
  Effect.gen(function* () {
    for (;;) {
      const subscribed = yield* Deferred.make<void>();
      const changed = yield* reads.Changes().pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.drop(1),
        Stream.runHead,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.await(subscribed);
      const answer = yield* Effect.result(reads.SearchUnits(request("")));
      if (answer._tag === "Success" && answer.success.state._tag === "Ready")
        return yield* Fiber.interrupt(changed);
      yield* Fiber.join(changed);
    }
  });

const unitReads = (source: UnitSource, unitWindow?: number) => {
  const { itemSearch, connection } = source.layers(unitWindow);
  return Layer.effect(UnitReads)(
    Effect.tap(
      makeInProcessClient({ snapshotRevision, itemSearch }),
      unitsBuilt,
    ),
  ).pipe(Layer.provide(connection));
};

const units = (query: string, options?: UnitQuery) =>
  Effect.flatMap(Effect.service(UnitReads), (reads) =>
    reads.SearchUnits(request(query, options)),
  );

const keyed = (query: string, options?: UnitQuery) =>
  Effect.map(units(query, options), (answer) => keys(answer));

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

        it.effect("matches the last unquoted word as a prefix", () =>
          Effect.gen(function* () {
            const prefix = yield* keyed("ledg");
            const quoted = yield* keyed('"ledg"');
            expect({ prefix, quoted }).toEqual({
              prefix: ["GAZZZZZ4"],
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
              expect({ named, none }).toEqual({
                named: ["ZEPKEPT2"],
                none: [],
              });
            }),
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
              expect({ abstract, annotation, none }).toEqual({
                abstract: ["GAZZZZZ2"],
                annotation: ["QCMNT222", "QTEXT222"],
                none: [],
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
              expect({ keys: keys(answer), cut: answer.cut }).toEqual({
                keys: ["KELC2222", "KELD2222", "KELE2222"],
                cut: true,
              }),
            ),
        );
      });
    },
  );

function unitIndex() {
  const sqlite = new DatabaseSync(":memory:", { allowExtension: true });
  loadSearchTokenizer(sqlite, LIBRARY!);
  createFixtureSchema(sqlite);
  sqlite.exec(SEED);
  const db = connectClient(sqlite);
  const follow = followLocalSearchIndex(db, searchSource(db));
  while (writeLocalSearchStep(db, follow, 500) > 0);
  while (writeLocalUnitStep(db) > 0);
  return { sqlite, db, [Symbol.dispose]: () => sqlite.close() };
}

const unitsIn = (db: ZoteroDatabase, query: string, options?: UnitQuery) =>
  searchUnits((f) => Effect.sync(() => f(db)), request(query, options));

const ITEMS = 28;

describe.skipIf(LIBRARY === null)(
  `the unit search of one index file${skip}`,
  () => {
    it.effect("gives the live paper of an annotation as its parent", () =>
      Effect.gen(function* () {
        using index = unitIndex();
        const answer = yield* unitsIn(index.db, "zephyr");
        expect(
          answer.hits.map(({ key, parentItemID }) => [key, parentItemID]),
        ).toEqual([["ZEPKEPT2", 1]]);
      }),
    );

    it.effect(
      "answers that the units build, with the items at or below the cursor, and hits from the units that exist",
      () =>
        Effect.gen(function* () {
          using index = unitIndex();
          index.sqlite
            .exec(`delete from unitIndex where rowid in (select unitID from unitIndexUnits where itemID > 202);
        delete from unitIndexUnits where itemID > 202;
        insert into unitIndexMeta (key, value) values ('cursor', 202)`);
          const building = yield* unitsIn(index.db, "quillon");
          const unbuilt = yield* unitsIn(index.db, "kel");
          expect({ keys: keys(building), state: building.state }).toEqual({
            keys: ["QCMNT222", "QTEXT222", "GAZZZZZ2"],
            state: { _tag: "Building", done: 14, total: ITEMS },
          });
          expect(keys(unbuilt)).toEqual([]);
        }),
    );

    it.effect.each([
      [
        "of another version",
        "update unitIndexMeta set value = 1 where key = 'version'",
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
          using index = unitIndex();
          index.sqlite.exec(change);
          const answer = yield* unitsIn(index.db, "quillon");
          expect(answer).toEqual({
            hits: [],
            state: { _tag: "Building", done: 0, total: ITEMS },
            cut: false,
          });
        }),
    );

    it.effect.each([
      ["is gone", "delete from items where key = 'ZEPKEPT2'"],
      [
        "holds another key",
        "update items set key = 'ZEPMOVED' where key = 'ZEPKEPT2'",
      ],
    ] as const)("gives no hit for a unit whose item %s", ([, change]) =>
      Effect.gen(function* () {
        using index = unitIndex();
        index.sqlite.exec(change);
        const answer = yield* unitsIn(index.db, "zephyr");
        expect(keys(answer)).toEqual([]);
      }),
    );

    it("tokenizes each term of the vocabulary to itself, so a prefix alternative matches its term", () => {
      using index = unitIndex();
      const terms = index.db
        .all<{ term: string }>("select distinct term from unitIndexTerms")
        .map((row) => row.term);
      const tokens = unitTokens(index.db, terms).map((found) =>
        found.map(([term]) => term),
      );
      expect(terms.length).toBeGreaterThan(20);
      expect(
        terms.filter((term, place) => tokens[place]?.join(" ") !== term),
      ).toEqual([]);
    });
  },
);
