import type { SeededApi } from "#__fixtures__/web-api.ts";
import type { WebApiSourceOptions } from "#worker/web-api-source.ts";
import { it } from "@effect/vitest";
import type { Layer as LayerType } from "effect";
import { Context, Effect, Layer } from "effect";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect } from "vitest";

import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import { matchRuleSeed } from "#__fixtures__/match-rules.ts";
import {
  PARITY_PAPERS as PAPERS,
  PARITY_QUERIES as QUERIES,
} from "#__fixtures__/parity-library.ts";
import {
  keptEngine,
  loadSearchEngine,
  mobileWebApiSource,
  nodeWebApiSource,
  seededApi,
} from "#__fixtures__/web-api.ts";
import { REPLICA_FILES } from "#contract/web-worker.ts";
import { Connection } from "#worker/connection.ts";
import { ItemSearch, layerFullTextItemSearch } from "#worker/item-search.ts";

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
