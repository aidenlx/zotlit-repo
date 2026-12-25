import { Context, Effect, Fiber, Layer, Redacted, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

import { loadSqliteWasm } from "@zotlit/sqlite/wasm";
import type { SqliteWasm } from "@zotlit/sqlite/wasm";
import { searchIndexSettled } from "@zotlit/zotero-reads/__fixtures__/search-index.ts";
import { REPLICA_FILES } from "@zotlit/zotero-reads/contract/web-worker.ts";
import { Connection } from "@zotlit/zotero-reads/worker/connection.ts";
import {
  ItemSearch,
  layerFullTextItemSearch,
} from "@zotlit/zotero-reads/worker/item-search.ts";
import { wasmReplicaDriver } from "@zotlit/zotero-reads/worker/replica-driver-wasm.ts";
import { SEARCH_BUDGET_MIB } from "@zotlit/zotero-reads/worker/replica-driver.ts";
import { layerWebApiSource } from "@zotlit/zotero-reads/worker/web-api-source.ts";

const [REPLICA_FILE] = REPLICA_FILES;

export interface PassQuery {
  readonly q: string;
  readonly class: string;
}

export interface PassJob {
  readonly base: string;
  readonly key: string;
  readonly userID: number;
  readonly storage: "opfs-sahpool" | "memory";
  readonly poolDirectory: string;
  readonly update: number;
  readonly wasm: Uint8Array<ArrayBuffer>;
  readonly queries: readonly PassQuery[];
  readonly recordKeys?: readonly string[];
  readonly keep?: boolean;
  readonly restart?: boolean;
}

export type PassRecords = readonly (readonly [
  key: string,
  creators: string,
  year: string,
  date: string,
])[];

export type PassAnswers = readonly {
  readonly q: string;
  readonly hits: readonly (readonly [key: string, matches: unknown])[];
}[];

export interface PassResult {
  readonly summary: {
    readonly storage: string;
    readonly sqlite: string;
    readonly queries: number;
    readonly update: number;
    readonly ms: Record<string, number>;
    readonly heapPeakMiB: Record<string, number>;
    readonly wasmMiB: Record<string, number>;
    readonly revisedHits: number | null;
    readonly firstBuildDone: number | null;
    readonly firstBuildTotal: number | null;
    readonly syncBuildDone: number | null;
    readonly syncBuildTotal: number | null;
    readonly p50: number;
    readonly p95: number;
    readonly max: number;
    readonly p95ByClass: Record<string, number>;
    readonly failure: string | null;
    readonly userAgent: string;
    readonly searchBudgetMiB: number;
  };
  readonly answers: PassAnswers;
  readonly finalAnswers: PassAnswers;
  readonly records: PassRecords;
}

export interface PassProbe {
  readonly now?: () => number;
  readonly wasmMiB: () => number;
  readonly heapPeakMiB: () => number;
}

const percentile = (values: readonly number[], p: number) =>
  values.toSorted((a, b) => a - b)[
    Math.min(values.length - 1, Math.floor(p * values.length))
  ] ?? 0;

const post = (url: string): Promise<void> =>
  fetch(url, { method: "POST" }).then(() => undefined);

export async function removePool(directory: string): Promise<void> {
  const parts = directory.split("/").filter(Boolean);
  const name = parts.pop();
  if (!name) return;
  let parent = await navigator.storage.getDirectory();
  for (const part of parts) parent = await parent.getDirectoryHandle(part);
  await parent.removeEntry(name, { recursive: true });
}

const rounded = (value: number, places: number) =>
  Math.round(value * 10 ** places) / 10 ** places;

export async function runPass(
  job: PassJob,
  { wasmMiB, heapPeakMiB, now }: PassProbe,
): Promise<PassResult> {
  const ms: Record<string, number> = {};
  const heap: Record<string, number> = {};
  const wasm: Record<string, number> = {};
  const mark = (phase: string) =>
    Effect.promise(() => post(`${job.base}_/mark?phase=${phase}`));
  const phase = <A, E, R>(name: string, body: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      yield* mark(`${name}:start`);
      heapPeakMiB();
      const started = now?.();
      const value = yield* body;
      if (started !== undefined && now) ms[name] = Math.round(now() - started);
      heap[name] = heapPeakMiB();
      wasm[name] = wasmMiB();
      yield* mark(`${name}:end`);
      return value;
    });
  const loadStarted = now?.();
  const engine = await loadSqliteWasm(
    job.storage === "memory"
      ? { wasm: job.wasm, storage: "memory" }
      : { wasm: job.wasm, storage: "opfs-sahpool", directory: job.poolDirectory },
  );
  if (loadStarted !== undefined && now) ms.engineLoad = Math.round(now() - loadStarted);
  wasm.loaded = wasmMiB();
  const kept: SqliteWasm = {
    ...engine,
    close: () => undefined,
    [Symbol.dispose]: () => undefined,
  };
  const source = (tokenizerVersion: number | null) =>
    layerWebApiSource({
      driver: Effect.succeed(wasmReplicaDriver(kept, { tokenizerVersion })),
      initial: {
        source: "web-api",
        apiKey: Redacted.make(job.key),
        baseUrl: job.base.replace(/\/$/u, ""),
        poolDirectory: job.poolDirectory,
        logLevel: null,
        consentedUserID: job.userID,
      },
    }).pipe(Layer.provide(FetchHttpClient.layer));
  const indexed = Layer.provideMerge(
    layerFullTextItemSearch({ slipTerms: 8 }),
    source(1),
  );
  const answers: {
    q: string;
    hits: (readonly [string, unknown])[];
  }[] = [];
  const times: number[] = [];
  const byClass: Record<string, number[]> = {};
  let revisedHits: number | null = null;
  let firstBuildDone: number | null = null;
  let firstBuildTotal: number | null = null;
  const counted = (state: {
    readonly _tag: string;
    readonly done?: number;
    readonly total?: number;
  }) =>
    Effect.sync(() => {
      if (state._tag !== "Building") return;
      firstBuildDone = Math.max(firstBuildDone ?? 0, state.done ?? 0);
      firstBuildTotal = Math.max(firstBuildTotal ?? 0, state.total ?? 0);
    });
  let syncBuildDone: number | null = null;
  let syncBuildTotal: number | null = null;
  const countedInSync = (state: {
    readonly _tag: string;
    readonly done?: number;
    readonly total?: number;
  }) =>
    Effect.sync(() => {
      if (state._tag !== "Building") return;
      syncBuildDone = Math.max(syncBuildDone ?? 0, state.done ?? 0);
      syncBuildTotal = Math.max(syncBuildTotal ?? 0, state.total ?? 0);
    });
  const asked = (
    search: ItemSearch["Service"],
    into: { q: string; hits: (readonly [string, unknown])[] }[],
  ) =>
    Effect.forEach(job.queries, ({ q }) =>
      Effect.map(
        search.search({ libraryIDs: [1], query: q, limit: 50 }),
        (hits) => {
          into.push({
            q,
            hits: hits.map((hit) => [hit.item.key, hit.matches] as const),
          });
        },
      ), { concurrency: 1 },
    );
  const finalAnswers: { q: string; hits: (readonly [string, unknown])[] }[] =
    [];
  let records: PassRecords = [];
  const readRecords = () => {
    const keys = job.recordKeys ?? [];
    if (keys.length === 0) return;
    const client = kept.open({ file: REPLICA_FILE });
    try {
      records = client.db
        .all<{ key: string; creators: string; year: string; date: string }>(
          `select d.key, s.creators, s.year, coalesce((select v.value from itemData as t join fieldsCombined as f on f.fieldID = t.fieldID join itemDataValues as v on v.valueID = t.valueID where t.itemID = d.itemID and f.fieldName = 'date'), '') as date from itemIndexItems as d join itemIndex as s on s.rowid = d.itemID where d.key in (select value from json_each('${JSON.stringify(keys)}')) order by d.key`,
        )
        .map((row) => [row.key, row.creators, row.year, row.date] as const);
    } finally {
      client.close();
    }
  };
  let failure: string | null = null;
  const restartRun = Effect.scoped(
    Effect.gen(function* () {
      const context = yield* phase(
        "restartAnswer",
        Effect.tap(Layer.build(indexed), (built) =>
          Effect.gen(function* () {
            const search = Context.get(built, ItemSearch);
            const progress = yield* Stream.runForEach(
              search.changes ?? Stream.empty,
              (event) => event._tag === "search-index" ? counted(event.state) : Effect.void,
            ).pipe(Effect.forkChild({ startImmediately: true }));
            yield* Effect.flatMap(search.status, (state) => counted(state));
            yield* searchIndexSettled(search);
            yield* Fiber.interrupt(progress);
            return yield* search.search({
              libraryIDs: [1],
              query: job.queries[0]?.q ?? "",
              limit: 50,
            });
          }),
        ),
      );
      yield* asked(Context.get(context, ItemSearch), finalAnswers);
    }),
  );
  await Effect.runPromise(
    (job.restart ? restartRun : Effect.gen(function* () {
      yield* phase(
        "syncWithoutIndex",
        Effect.scoped(
          Effect.flatMap(
            Layer.build(source(null)),
            (context) => Context.get(context, Connection).refresh,
          ),
        ),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* phase(
            "firstAnswer",
            Effect.tap(Layer.build(indexed), (built) =>
              Effect.gen(function* () {
                const search = Context.get(built, ItemSearch);
                const progress = yield* Stream.runForEach(
                  search.changes ?? Stream.empty,
                  (event) => event._tag === "search-index" ? counted(event.state) : Effect.void,
                ).pipe(Effect.forkChild({ startImmediately: true }));
                yield* Effect.flatMap(search.status, (state) => counted(state));
                yield* searchIndexSettled(search);
                yield* Fiber.interrupt(progress);
                return yield* search.search({
                  libraryIDs: [1],
                  query: job.queries[0]?.q ?? "",
                  limit: 50,
                });
              }),
            ),
          );
          const connection = Context.get(context, Connection);
          const search = Context.get(context, ItemSearch);
          yield* phase(
            "queries",
            Effect.forEach(job.queries, ({ q, class: name }) =>
              Effect.gen(function* () {
                const at = now?.();
                const hits = yield* search.search({
                  libraryIDs: [1],
                  query: q,
                  limit: 50,
                });
                if (at !== undefined && now) {
                  const took = now() - at;
                  times.push(took);
                  (byClass[name] ??= []).push(took);
                }
                answers.push({
                  q,
                  hits: hits.map((hit) => [hit.item.key, hit.matches] as const),
                });
              }), { concurrency: 1 },
            ),
          );
          if (job.update === 0) return;
          yield* Effect.promise(() =>
            post(`${job.base}_/mutate?count=${job.update}`),
          );
          const revised = yield* phase(
            "update",
            Effect.andThen(
              Effect.andThen(connection.refresh, searchIndexSettled(search)),
              search.search({ libraryIDs: [1], query: "revised", limit: 50 }),
            ),
          );
          revisedHits = revised.length;
        }),
      );
      yield* Effect.sync(readRecords);
      if (job.update === 0) return;
      yield* Effect.sync(() => engine.remove(REPLICA_FILE));
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* phase(
            "syncWithIndex",
            Effect.tap(Layer.build(indexed), (built) =>
              Effect.gen(function* () {
                const search = Context.get(built, ItemSearch);
                const progress = yield* Stream.runForEach(
                  search.changes ?? Stream.empty,
                  (event) => event._tag === "search-index" ? countedInSync(event.state) : Effect.void,
                ).pipe(Effect.forkChild({ startImmediately: true }));
                yield* Effect.flatMap(search.status, (state) =>
                  countedInSync(state),
                );
                yield* Context.get(built, Connection).refresh;
                yield* searchIndexSettled(search);
                yield* Fiber.interrupt(progress);
                return yield* search.search({
                  libraryIDs: [1],
                  query: "revised",
                  limit: 1,
                });
              }),
            ),
          );
          yield* asked(Context.get(context, ItemSearch), finalAnswers);
        }),
      );
    })).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          failure = String(cause);
        }),
      ),
    ),
  );
  engine.close();
  if (!job.keep) {
    if (job.storage === "opfs-sahpool") await removePool(job.poolDirectory);
  }
  return {
    summary: {
      storage: engine.storage,
      sqlite: engine.version,
      queries: job.queries.length,
      update: job.update,
      ms,
      heapPeakMiB: heap,
      wasmMiB: wasm,
      revisedHits,
      firstBuildDone,
      firstBuildTotal,
      syncBuildDone,
      syncBuildTotal,
      p50: rounded(percentile(times, 0.5), 2),
      p95: rounded(percentile(times, 0.95), 2),
      max: rounded(Math.max(0, ...times), 1),
      p95ByClass: Object.fromEntries(
        Object.entries(byClass).map(([name, values]) => [
          name,
          rounded(percentile(values, 0.95), 2),
        ]),
      ),
      failure,
      userAgent: globalThis.navigator?.userAgent ?? "node",
      searchBudgetMiB: SEARCH_BUDGET_MIB,
    },
    answers,
    finalAnswers,
    records,
  };
}
