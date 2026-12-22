import type { UnitRequest } from "#__fixtures__/unit-library.ts";
import type { SeededApi } from "#__fixtures__/web-api.ts";
import type { ZoteroReadsClient } from "#contract/rpc.ts";
import type { WebApiSourceOptions } from "#worker/web-api-source.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import type { FileSystem, Layer as LayerType } from "effect";
import { Context, Effect, Layer } from "effect";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { SEARCH_KINDS } from "@zotlit/item-query";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { parseSearch } from "@zotlit/shared/search-string";

import { fileConfig } from "#__fixtures__/in-process.ts";
import { matchRuleSeed } from "#__fixtures__/match-rules.ts";
import {
  PARITY_PAPERS as PAPERS,
  PARITY_QUERIES as QUERIES,
} from "#__fixtures__/parity-library.ts";
import {
  UNIT_ABSTRACTS,
  UNIT_ANNOTATIONS,
  unitLibrarySeed,
  unitRequest,
  unitsBuilt,
} from "#__fixtures__/unit-library.ts";
import {
  keptEngine,
  loadSearchEngine,
  mobileWebApiSource,
  nodeWebApiSource,
  seededApi,
} from "#__fixtures__/web-api.ts";
import { REPLICA_FILES } from "#contract/web-worker.ts";
import { layerLocalItemSearch } from "#desktop/local-search.ts";
import { snapshotRevision } from "#desktop/snapshot-revision.ts";
import { layerSource } from "#desktop/source.ts";
import { Connection } from "#worker/connection.ts";
import { makeInProcessClient } from "#worker/in-process.ts";
import { ItemSearch, layerFullTextItemSearch } from "#worker/item-search.ts";
import { layerAbsentFileSystem } from "#worker/serve-web-api.ts";

const [REPLICA_FILE] = REPLICA_FILES;

const LIBRARY = hostLibrary();
const ACCOUNT = { userID: 42, username: "reader" } as const;
const replicas = mkdtempSync(join(tmpdir(), "zotlit-full-text-parity-"));
afterAll(() => rmSync(replicas, { recursive: true, force: true }));

type Source = LayerType.Layer<Connection, never, never>;

const nodeSource = (
  seeded: SeededApi,
  directory: string,
  options: Partial<WebApiSourceOptions> = {},
): Source =>
  nodeWebApiSource(seeded, {
    directory,
    searchTokenizer: { library: LIBRARY!, version: 1 },
    ...options,
  });

const opened = (source: Source) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      Layer.provideMerge(layerFullTextItemSearch({ slipTerms: 8 }), source),
    );
    const connection = Context.get(context, Connection);
    const search = Context.get(context, ItemSearch);
    const answers = Effect.forEach(
      QUERIES,
      (query) =>
        Effect.map(
          search.search({ libraryIDs: [1], query, limit: 50 }),
          (hits) => ({
            query,
            hits: hits.map((hit) => [hit.item.key, hit.matches] as const),
          }),
        ),
      { concurrency: 1 },
    );
    const read = <A extends Record<string, unknown>>(text: string) =>
      Effect.scoped(Effect.map(connection.borrow, (db) => db.get<A>(text)));
    const marked = read<{ value: number }>(
      "select value from itemIndexMeta where key = 'crossHost'",
    );
    const pageSize = Effect.map(
      read<{ page_size: number }>("pragma page_size"),
      (row) => Number(row?.page_size),
    );
    return { connection, answers, marked, pageSize };
  });

const MARK = "insert into itemIndexMeta (key, value) values ('crossHost', 1)";

function markFile(path: string): void {
  using sqlite = new DatabaseSync(path);
  sqlite.exec(MARK);
}

describe.skipIf(LIBRARY === null)(
  `the full-text index on the SQLite Engine and on node:sqlite${LIBRARY === null ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})` : ""}`,
  () => {
    it.effect(
      "gives the same result lists and title highlights for each query",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(PAPERS), ACCOUNT);
          const node = yield* opened(
            nodeSource(seeded, mkdtempSync(join(replicas, "node-"))),
          );
          yield* node.connection.refresh;
          const wasm = yield* opened(mobileWebApiSource(seeded));
          yield* wasm.connection.refresh;
          const fromNode = yield* node.answers;
          expect(fromNode.some(({ hits }) => hits.length > 10)).toBe(true);
          const answers = yield* wasm.answers;
          expect(answers).toEqual(fromNode);
        }),
      60_000,
    );

    it.effect(
      "reads on the SQLite Engine the index file that node:sqlite wrote, with no rebuild",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(PAPERS), ACCOUNT);
          const directory = mkdtempSync(join(replicas, "node-"));
          const fromNode = yield* Effect.scoped(
            Effect.gen(function* () {
              const node = yield* opened(nodeSource(seeded, directory));
              yield* node.connection.refresh;
              const pageSize = yield* node.pageSize;
              expect(pageSize).toBe(4096);
              return yield* node.answers;
            }),
          );
          markFile(join(directory, REPLICA_FILE));
          const searchEngine = yield* Effect.promise(() => loadSearchEngine());
          const kept = keptEngine(searchEngine);
          {
            using database = kept.engine.open({ file: REPLICA_FILE });
            database.import(
              new Uint8Array(readFileSync(join(directory, REPLICA_FILE))),
            );
          }
          const wasm = yield* opened(
            mobileWebApiSource(seeded, { engine: Effect.succeed(kept.engine) }),
          );
          const answers = yield* wasm.answers;
          expect(answers).toEqual(fromNode);
          const marked = yield* wasm.marked;
          expect(marked).toEqual({ value: 1 });
          const pageSize = yield* wasm.pageSize;
          expect(pageSize).toBe(4096);
        }),
      60_000,
    );

    it.effect(
      "reads on node:sqlite the index file that the SQLite Engine wrote, with no rebuild",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(PAPERS), ACCOUNT);
          const searchEngine = yield* Effect.promise(() => loadSearchEngine());
          const kept = keptEngine(searchEngine);
          const fromWasm = yield* Effect.scoped(
            Effect.gen(function* () {
              const wasm = yield* opened(
                mobileWebApiSource(seeded, {
                  engine: Effect.succeed(kept.engine),
                }),
              );
              yield* wasm.connection.refresh;
              const pageSize = yield* wasm.pageSize;
              expect(pageSize).toBe(4096);
              return yield* wasm.answers;
            }),
          );
          const directory = mkdtempSync(join(replicas, "wasm-"));
          {
            using database = kept.engine.open({ file: REPLICA_FILE });
            writeFileSync(join(directory, REPLICA_FILE), database.export());
          }
          markFile(join(directory, REPLICA_FILE));
          const node = yield* opened(nodeSource(seeded, directory));
          const answers = yield* node.answers;
          expect(answers).toEqual(fromWasm);
          const marked = yield* node.marked;
          expect(marked).toEqual({ value: 1 });
          const pageSize = yield* node.pageSize;
          expect(pageSize).toBe(4096);
        }),
      60_000,
    );
  },
);

const UNIT_WORDS = [
  ...new Set(
    [
      ...UNIT_ANNOTATIONS.flatMap(({ text, comment }) => [text, comment]),
      ...UNIT_ABSTRACTS,
    ]
      .join(" ")
      .split(" ")
      .filter((word) => word !== ""),
  ),
];

const UNIT_QUERIES: readonly UnitRequest[] = [
  ...UNIT_WORDS.flatMap((word) => [
    unitRequest(word, { libraryIDs: [1, 2] }),
    unitRequest(`"${word}"`, { libraryIDs: [2, 1] }),
    unitRequest(word.slice(0, 2), { libraryIDs: [1, 2] }),
    unitRequest(`${word} -kel`, { libraryIDs: [1], kinds: ["annotation"] }),
    unitRequest(`zephyr ${word}`, { libraryIDs: [1, 2], kinds: ["abstract"] }),
  ]),
  unitRequest('"river towns"'),
  unitRequest("研究方法"),
  unitRequest("quillon notes kept", { libraryIDs: [1, 2] }),
  unitRequest("wharfage", { libraryIDs: [1, 2] }),
  unitRequest("dues quay", { libraryIDs: [2, 1] }),
  unitRequest('"tolls & dues"'),
  unitRequest("portolan"),
  unitRequest("wharfage", { libraryIDs: [1, 2], kinds: ["note"] }),
];

const setReads = Effect.fnUntraced(function* (source: Source) {
  const context = yield* Layer.build(source);
  const connection = Context.get(context, Connection);
  yield* connection.refresh;
  const port = (unitWindow?: number) =>
    Effect.map(
      Layer.build(layerFullTextItemSearch({ slipTerms: 8, unitWindow })).pipe(
        Effect.provideContext(context),
      ),
      (built) => Context.get(built, ItemSearch),
    );
  const narrow = yield* port(1);
  const uncut = yield* port();
  const papers = yield* Effect.scoped(
    Effect.map(connection.borrow, (db) =>
      db
        .all<{ itemID: number }>(
          `select i.itemID from items as i join itemTypesCombined as t using (itemTypeID)
            where t.typeName not in ('attachment', 'annotation', 'note') order by i.itemID`,
        )
        .map(({ itemID }) => Number(itemID)),
    ),
  );
  const answers = [];
  for (const word of UNIT_WORDS)
    for (const within of papers.flatMap((paper, place) => [
      [paper],
      papers.slice(place),
    ])) {
      const request = {
        terms: parseSearch(word, []).terms,
        kinds: SEARCH_KINDS,
        libraryIDs: [1, 2],
        hit: null,
      };
      const whole = yield* uncut.find(request);
      const set = yield* narrow.find({ ...request, within });
      const window = yield* narrow.find(request);
      answers.push({
        set,
        model: {
          ...whole,
          hits: whole.hits.filter((hit) => within.includes(hit.parentItemID)),
        },
        cut: window.indexes.some(({ cut }) => cut),
      });
    }
  return answers;
});

const unitAnswers = (reads: ZoteroReadsClient) =>
  Effect.forEach(
    UNIT_QUERIES,
    (request) =>
      Effect.map(reads.SearchUnits(request), ({ hits, cut, state }) => ({
        request,
        cut,
        state,
        hits: hits.map(({ kind, key, libraryID, score, ranges }) => ({
          kind,
          key,
          libraryID,
          score: Math.round(score * 1e9) / 1e9,
          ranges,
        })),
      })),
    { concurrency: 1 },
  );

const unitClient = (
  itemSearch: LayerType.Layer<ItemSearch, never, Connection>,
  connection: LayerType.Layer<Connection | FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(connection);
    const reads = yield* makeInProcessClient({
      snapshotRevision,
      itemSearch,
    }).pipe(Effect.provideContext(context));
    yield* unitsBuilt(reads);
    return reads;
  });

describe.skipIf(LIBRARY === null)(
  `the unit search of the local index and of the replica${LIBRARY === null ? " (skipped: no Search Tokenizer library)" : ""}`,
  () => {
    it.effect(
      "gives the same hits, kinds, order and ranges for each uncut answer",
      () =>
        Effect.gen(function* () {
          const seed = unitLibrarySeed();
          const databasePath = join(
            mkdtempSync(join(replicas, "local-")),
            "zotero.sqlite",
          );
          {
            using db = new DatabaseSync(databasePath);
            createFixtureSchema(db);
            db.exec(seed);
          }
          const config = {
            ...fileConfig(databasePath, null),
            searchIndex: {
              library: LIBRARY!,
              version: 1,
              path: join(databasePath, "..", "search.sqlite"),
            },
          };
          const local = yield* unitClient(
            layerLocalItemSearch(config),
            layerSource({ initial: config }).pipe(
              Layer.provideMerge(NodeFileSystem.layer),
            ),
          );
          const seeded = seededApi(seed, ACCOUNT);
          const node = yield* unitClient(
            layerFullTextItemSearch({ slipTerms: 8 }),
            Layer.merge(
              nodeSource(seeded, mkdtempSync(join(replicas, "node-"))),
              layerAbsentFileSystem,
            ),
          );
          const wasm = yield* unitClient(
            layerFullTextItemSearch({ slipTerms: 8 }),
            Layer.merge(mobileWebApiSource(seeded), layerAbsentFileSystem),
          );
          const fromLocal = yield* unitAnswers(local);
          expect(fromLocal.every(({ cut }) => !cut)).toBe(true);
          expect(
            fromLocal.filter(({ hits }) => hits.length > 1).length,
          ).toBeGreaterThan(20);
          const fromNode = yield* unitAnswers(node);
          const fromWasm = yield* unitAnswers(wasm);
          expect(fromNode).toEqual(fromLocal);
          expect(fromWasm).toEqual(fromLocal);
        }).pipe(Effect.scoped),
      60_000,
    );

    it.effect(
      "gives a search in a set of papers each hit and the order of an uncut read of the replica, with no cut and no cursor, on both engines",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(unitLibrarySeed(), ACCOUNT);
          for (const source of [
            nodeSource(seeded, mkdtempSync(join(replicas, "node-"))),
            mobileWebApiSource(seeded),
          ]) {
            const answers = yield* setReads(source);
            expect(answers.map(({ set }) => set)).toEqual(
              answers.map(({ model }) => model),
            );
            expect(
              answers.every(({ set }) =>
                set.indexes.every(
                  ({ state, cut }) => state._tag === "Ready" && !cut,
                ),
              ),
            ).toBe(true);
            expect(
              answers.filter(({ set, cut }) => cut && set.hits.length > 1)
                .length,
            ).toBeGreaterThan(20);
          }
        }).pipe(Effect.scoped),
      60_000,
    );
  },
);
