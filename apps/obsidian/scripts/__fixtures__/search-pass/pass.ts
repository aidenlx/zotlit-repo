import { Context, Effect, Fiber, Layer, Redacted, Stream } from "effect";

import { loadSqliteWasm } from "@zotlit/drizzle-sqlite-wasm";
import type { SqliteWasm } from "@zotlit/drizzle-sqlite-wasm";
import { searchIndexSettled } from "@zotlit/zotero-reads/__fixtures__/search-index.ts";
import { REPLICA_FILE } from "@zotlit/zotero-reads/contract/web-worker.ts";
import { Connection } from "@zotlit/zotero-reads/worker/connection.ts";
import {
  ItemSearch,
  layerFullTextItemSearch,
} from "@zotlit/zotero-reads/worker/item-search.ts";
import { wasmReplicaDriver } from "@zotlit/zotero-reads/worker/replica-driver-wasm.ts";
import { layerWebApiSource } from "@zotlit/zotero-reads/worker/web-api-source.ts";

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
}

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
    readonly p50: number;
    readonly p95: number;
    readonly max: number;
    readonly p95ByClass: Record<string, number>;
    readonly failure: string | null;
    readonly userAgent: string;
  };
  readonly answers: PassAnswers;
}

export interface PassProbe {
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
  { wasmMiB, heapPeakMiB }: PassProbe,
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
      const started = performance.now();
      const value = yield* body;
      ms[name] = Math.round(performance.now() - started);
      heap[name] = heapPeakMiB();
      wasm[name] = wasmMiB();
      yield* mark(`${name}:end`);
      return value;
    });
  const engine = await loadSqliteWasm(
    job.storage === "memory"
      ? { wasm: job.wasm, storage: "memory" }
      : { wasm: job.wasm, storage: "opfs-sahpool", directory: job.poolDirectory },
  );
  wasm.loaded = wasmMiB();
  const kept: SqliteWasm = {
    ...engine,
    close: () => undefined,
    [Symbol.dispose]: () => undefined,
  };
  const source = (tokenizerVersion: number | null) =>
    layerWebApiSource({
      driver: Effect.succeed(wasmReplicaDriver(kept, { tokenizerVersion })),
      fetch: (url, init) => fetch(url, init),
      initial: {
        source: "web-api",
        apiKey: Redacted.make(job.key),
        baseUrl: job.base.replace(/\/$/u, ""),
        poolDirectory: job.poolDirectory,
        logLevel: null,
        consentedUserID: job.userID,
      },
    });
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
  const counted = (state: { readonly _tag: string; readonly done?: number }) =>
    Effect.sync(() => {
      if (state._tag === "Building")
        firstBuildDone = Math.max(firstBuildDone ?? 0, state.done ?? 0);
    });
  let failure: string | null = null;
  await Effect.runPromise(
    Effect.gen(function* () {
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
                  ({ state }) => counted(state),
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
                const at = performance.now();
                const hits = yield* search.search({
                  libraryIDs: [1],
                  query: q,
                  limit: 50,
                });
                const took = performance.now() - at;
                times.push(took);
                (byClass[name] ??= []).push(took);
                answers.push({
                  q,
                  hits: hits.map((hit) => [hit.item.key, hit.matches] as const),
                });
              }),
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
      if (job.update === 0) return;
      yield* Effect.sync(() => engine.remove(REPLICA_FILE));
      yield* phase(
        "syncWithIndex",
        Effect.scoped(
          Effect.flatMap(Layer.build(indexed), (context) =>
            Effect.andThen(
              Effect.andThen(
                Context.get(context, Connection).refresh,
                searchIndexSettled(Context.get(context, ItemSearch)),
              ),
              Context.get(context, ItemSearch).search({
                libraryIDs: [1],
                query: "revised",
                limit: 1,
              }),
            ),
          ),
        ),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          failure = String(cause);
        }),
      ),
    ),
  );
  engine.remove(REPLICA_FILE);
  engine.close();
  if (job.storage === "opfs-sahpool") await removePool(job.poolDirectory);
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
    },
    answers,
  };
}
