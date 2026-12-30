import type { SeededApi } from "#__fixtures__/web-api.ts";
import type { WorkerChannel } from "#__fixtures__/worker-channel.ts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope, Stream } from "effect";
import { readFileSync } from "node:fs";
import { describe, expect } from "vitest";

import type { ZoteroWriteDatabase } from "@zotlit/db";
import { sqliteEngine } from "@zotlit/search-tokenizer/libraries.ts";
import { loadSqliteWasm } from "@zotlit/sqlite/wasm";
import { fakeHttpClient } from "@zotlit/web-library/fake-zotero-api";

import type { QueryJobRunner } from "./handlers.ts";
import { layerFullTextItemSearch } from "./item-search.ts";
import { wasmReplicaDriver } from "./replica-driver-wasm.ts";
import type { ReplicaDriver } from "./replica-driver.ts";
import { serveWebApiReads } from "./serve-web-api.ts";
import { WEB_SEARCH } from "./serve-web.ts";

import { findIn, findJobs, findRequest } from "#__fixtures__/find-jobs.ts";
import {
  syntheticApi,
  syntheticLibrary,
} from "#__fixtures__/synthetic-library.ts";
import { webApiConfig } from "#__fixtures__/web-api.ts";
import { workerChannel } from "#__fixtures__/worker-channel.ts";
import { startWebWorker } from "#client/web-worker.ts";
import { WebWorkerInitSchema } from "#contract/web-worker-rpc.ts";

const ACCOUNT = { userID: 42, username: "reader" } as const;
const PAPERS = 1_000;
const LAST_NOTE = "LASTNTE2";

const SEARCHES = ["ItemQuery", "QueryAnswer", "SearchItems"] as const;
type Search = (typeof SEARCHES)[number];

const queryJobs: QueryJobRunner = {
  ...findJobs,
  answer: (job, read) =>
    Stream.fromEffect(
      Effect.map(Effect.scoped(findJobs.run(job, read)), (summary) => ({
        _tag: "Head" as const,
        summary,
      })),
    ),
};

/** Calls `onStep` in each write transaction of the replica. While the index builds, that is a build step. */
function steppedDriver(
  driver: ReplicaDriver,
  onStep: () => void,
): ReplicaDriver {
  const stepped = (db: ZoteroWriteDatabase): ZoteroWriteDatabase =>
    new Proxy(db, {
      get(target, key) {
        if (key === "transaction")
          return (write: (tx: ZoteroWriteDatabase) => unknown) =>
            target.transaction((tx) => {
              onStep();
              return write(tx);
            });
        const value: unknown = Reflect.get(target, key, target);
        const bound: unknown =
          typeof value === "function" ? value.bind(target) : value;
        return bound;
      },
    });
  return {
    ...driver,
    open: (file) => {
      const handle = driver.open(file);
      return Object.defineProperty({ ...handle }, "db", {
        get: () => stepped(handle.db),
      });
    },
  };
}

type RpcMessage = readonly [
  number,
  {
    readonly _tag: string;
    readonly tag?: string;
    readonly id?: string;
    readonly requestId?: string;
  }?,
];

/**
 * Counts, for each search, the build steps from its message to its answer. The
 * window of the product runs beside the Worker, so a search can come during a
 * step. Here both share one thread, so `holdNext` keeps the next searches back
 * and sends them inside the next step.
 */
function searchWire(channel: WorkerChannel) {
  const open = new Map<string, { readonly search: Search; steps: number }>();
  const steps: Record<Search, number[]> = {
    ItemQuery: [],
    QueryAnswer: [],
    SearchItems: [],
  };
  const held: (() => void)[] = [];
  let toHold = 0;
  let ended = false;
  const release = (met: number) => {
    for (const post of held.splice(0)) post();
    for (const search of open.values()) search.steps += met;
  };
  return {
    steps,
    holdNext: (count: number) => {
      if (!ended) toHold = count;
    },
    onStep: () => release(1),
    end: () => {
      ended = true;
      toHold = 0;
      release(0);
    },
    scope: {
      ...channel.scope,
      postMessage: (message: unknown) => {
        const [, body] = message as RpcMessage;
        const search =
          body?._tag === "Exit" ? open.get(body.requestId!) : undefined;
        if (search) {
          open.delete(body!.requestId!);
          steps[search.search].push(search.steps);
        }
        channel.scope.postMessage(message);
      },
    },
    spawn: () => {
      const worker = channel.spawn();
      const post = worker.postMessage.bind(worker);
      const postMessage = (message: unknown, transfer: Transferable[] = []) => {
        const [, body] = message as RpcMessage;
        const search =
          body?._tag === "Request"
            ? SEARCHES.find((tag) => tag === body.tag)
            : undefined;
        if (!search) return post(message, transfer);
        const send = () => {
          open.set(body!.id!, { search, steps: 0 });
          post(message, transfer);
        };
        if (toHold === 0) return send();
        toHold--;
        held.push(send);
      };
      return Object.assign(worker, { postMessage });
    },
  };
}

const startReads = Effect.fnUntraced(function* (
  seeded: SeededApi,
  jobs: QueryJobRunner = queryJobs,
) {
  const channel = yield* workerChannel;
  const wire = searchWire(channel);
  serveWebApiReads(
    wire.scope,
    {
      init: WebWorkerInitSchema,
      driver: ({ wasm, tokenizerVersion }) =>
        Effect.map(
          Effect.promise(() => loadSqliteWasm({ wasm, storage: "memory" })),
          (engine) =>
            steppedDriver(
              wasmReplicaDriver(engine, { tokenizerVersion }),
              wire.onStep,
            ),
        ),
      itemSearch: () => layerFullTextItemSearch(WEB_SEARCH),
    },
    { queryJobs: jobs },
  );
  const reads = yield* startWebWorker(
    {
      code: {
        source: new Blob(["/* worker */"]),
        floor: new Blob(["/* floor */"]),
      },
      wasm: new Uint8Array(readFileSync(sqliteEngine())),
      tokenizerVersion: 1,
    },
    {
      config: webApiConfig(seeded.key),
      storage: "memory",
      spawn: wire.spawn,
      http: fakeHttpClient(seeded.api),
    },
  );
  return { reads, wire };
});

describe("the index build of the online library behind its Worker", () => {
  it.effect(
    "takes one step at most between the message of a search and its answer, and indexes the whole library",
    () =>
      Effect.gen(function* () {
        const papers = syntheticLibrary(PAPERS);
        const seeded = syntheticApi(papers, ACCOUNT, { annotated: true });
        const last = papers.at(-1)!;
        seeded.api.user.putItem({
          key: LAST_NOTE,
          itemType: "note",
          parentItem: last.key,
          note: "<p>wharfage tolls</p>",
        });
        const { reads, wire } = yield* startReads(seeded);
        const synced = yield* reads
          .Refresh()
          .pipe(
            Effect.andThen(Effect.sync(wire.end)),
            Effect.forkScoped({ startImmediately: true }),
          );
        const building = () => synced.pollUnsafe() === undefined;
        yield* Effect.repeat(reads.SearchIndexStatus(), {
          until: (state) =>
            !building() || (state._tag === "Ready" && state.updating),
        });

        const request = findRequest(last.citationKey, { kinds: ["item"] });
        let serial = 0;
        const job = () => ({
          id: `search-${serial++}`,
          command: JSON.stringify(request),
        });
        const answers: Record<Search, Effect.Effect<unknown>> = {
          ItemQuery: Effect.suspend(() =>
            Effect.exit(reads.ItemQuery({ job: job() })),
          ),
          QueryAnswer: Effect.suspend(() =>
            Effect.exit(Stream.runCollect(reads.QueryAnswer({ job: job() }))),
          ),
          SearchItems: Effect.exit(
            reads.SearchItems({
              libraryIDs: [1],
              query: last.citationKey,
              limit: 5,
            }),
          ),
        };
        const sent = { ItemQuery: 0, QueryAnswer: 0, SearchItems: 0 };
        const answered = (search: Search) =>
          Effect.map(answers[search], (answer) => {
            sent[search]++;
            expect(JSON.stringify(answer)).toContain(last.key);
          });
        do {
          for (const search of SEARCHES) {
            // Two Query Answers take the two query slots of the Worker, so a third query waits for a slot.
            wire.holdNext(3);
            yield* Effect.all(
              [
                answered("QueryAnswer"),
                answered("QueryAnswer"),
                answered(search),
              ],
              { concurrency: 3 },
            );
            yield* answered(search);
            yield* answered(search);
          }
        } while (building());
        const count = (of: (steps: readonly number[]) => number) =>
          Object.fromEntries(
            SEARCHES.map((search) => [search, of(wire.steps[search])]),
          );
        expect(count((steps) => steps.length)).toEqual(sent);
        expect(count((steps) => Math.max(...steps))).toEqual({
          ItemQuery: 1,
          QueryAnswer: 1,
          SearchItems: 1,
        });
        const { hits } = yield* findIn(reads, findRequest("wharfage"));
        expect(hits.map(({ key }) => key)).toEqual([LAST_NOTE]);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.effect(
    "indexes the whole library while a batch of notes holds one Snapshot",
    () =>
      Effect.gen(function* () {
        const papers = syntheticLibrary(PAPERS);
        const released = yield* Deferred.make<void>();
        const { reads } = yield* startReads(syntheticApi(papers, ACCOUNT), {
          ...queryJobs,
          run: (job, read) =>
            job.id === "held"
              ? Effect.andThen(
                  Deferred.await(released),
                  queryJobs.run(job, read),
                )
              : queryJobs.run(job, read),
        });
        const held = yield* reads
          .ItemQuery({
            job: {
              id: "held",
              command: JSON.stringify(findRequest("", { kinds: ["item"] })),
            },
          })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        const synced = yield* reads
          .Refresh()
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Effect.repeat(reads.SyncStatus(), {
          until: (status) => status.lastApply !== undefined,
        });
        const pull = yield* Stream.toPull(reads.Snapshot());
        yield* pull;
        expect(synced.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(released, undefined);
        yield* Fiber.join(held);
        yield* Fiber.join(synced);
        const status = yield* reads.SearchIndexStatus();
        expect(status).toEqual({
          _tag: "Ready",
          updating: false,
        });
      }).pipe(Effect.scoped),
    20_000,
  );

  it.effect(
    "lets a sync end beside Snapshots that overlap with no gap",
    () =>
      Effect.gen(function* () {
        const [paper] = syntheticLibrary(1);
        const seeded = syntheticApi([paper!], ACCOUNT);
        const { reads } = yield* startReads(seeded);
        yield* reads.Refresh();

        const openSnapshot = Effect.gen(function* () {
          const scope = yield* Scope.make();
          const pull = yield* Stream.toPull(reads.Snapshot()).pipe(
            Scope.provide(scope),
          );
          yield* pull;
          return scope;
        });
        const overlapped: boolean[] = [];
        const overlapping = yield* Deferred.make<void>();
        yield* Effect.gen(function* () {
          let current = yield* openSnapshot;
          for (;;) {
            const next = yield* Effect.forkChild(openSnapshot, {
              startImmediately: true,
            });
            yield* Effect.repeat(reads.SyncStatus(), { times: 10 });
            overlapped.push(next.pollUnsafe() !== undefined);
            if (overlapped.length === 3)
              yield* Deferred.succeed(overlapping, undefined);
            yield* Scope.close(current, Exit.void);
            current = yield* Fiber.join(next);
          }
        }).pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Deferred.await(overlapping);
        expect(overlapped).toEqual([true, true, true]);

        seeded.api.user.updateItem(paper!.key, { title: "Wharfage tolls" });
        yield* reads.Refresh();
        const hits = yield* reads.SearchItems({
          libraryIDs: [1],
          query: "wharfage",
          limit: 5,
        });
        expect(hits.map(({ item }) => item.key)).toEqual([paper!.key]);
      }).pipe(Effect.scoped),
    60_000,
  );
});
