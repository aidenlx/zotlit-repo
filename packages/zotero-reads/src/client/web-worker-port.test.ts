import type { SeededApi } from "#__fixtures__/web-api.ts";
import type { QueryJobRunner } from "#worker/handlers.ts";
import { it } from "@effect/vitest";
import { Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { sqliteEngine } from "@zotlit/search-tokenizer/libraries.ts";
import { fakeRequestUrl } from "@zotlit/web-library/fake-zotero-api";

import { startReplicaWorker, startWebWorker } from "./web-worker.ts";

import { SEED } from "#__fixtures__/reads-seed.ts";
import { seededApi, webApiConfig } from "#__fixtures__/web-api.ts";
import { workerChannel } from "#__fixtures__/worker-channel.ts";
import { serveZoteroReadsReplica } from "#desktop/serve-replica.ts";
import { layerWebApiRequestPort } from "#worker/serve-web-api.ts";
import { serveZoteroReadsWeb } from "#worker/serve-web.ts";

const folders = mkdtempSync(join(tmpdir(), "zotlit-request-port-"));
afterAll(() => rmSync(folders, { recursive: true, force: true }));

const queryJobs = stubService<QueryJobRunner>("QueryJobRunner", {});

const ROOTS = [
  {
    name: "Mobile root",
    start: (seeded: SeededApi) =>
      Effect.gen(function* () {
        const channel = yield* workerChannel;
        serveZoteroReadsWeb(channel.scope, {
          httpClient: layerWebApiRequestPort,
          queryJobs,
        });
        return yield* startWebWorker(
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
            spawn: channel.spawn,
            send: fakeRequestUrl(seeded.api),
          },
        );
      }),
  },
  {
    name: "desktop root",
    start: (seeded: SeededApi) =>
      Effect.gen(function* () {
        const channel = yield* workerChannel;
        serveZoteroReadsReplica(channel.scope, {
          httpClient: layerWebApiRequestPort,
          queryJobs,
        });
        return yield* startReplicaWorker("/* worker */", {
          config: webApiConfig(seeded.key),
          replicaFolder: mkdtempSync(join(folders, "vault-")),
          searchTokenizer: null,
          spawn: channel.spawn,
          send: fakeRequestUrl(seeded.api),
        });
      }),
  },
];

const fetchCalls: unknown[] = [];

beforeEach(() => {
  fetchCalls.length = 0;
  vi.stubGlobal("fetch", (...args: unknown[]) => {
    fetchCalls.push(args);
    return Promise.reject(new TypeError("Failed to fetch"));
  });
  return () => vi.unstubAllGlobals();
});

const withItems = (count: number) => {
  const seeded = seededApi(SEED, { userID: 42, username: "reader" });
  for (let index = 0; index < count; index++)
    seeded.api.user.putItem({
      key: `PORT${String(index).padStart(4, "0")}`,
      itemType: "journalArticle",
    });
  return seeded;
};

const userVersion = (status: {
  readonly libraries: ReadonlyArray<{
    readonly library: { readonly type: string };
    readonly committedVersion: number | null;
  }>;
}) =>
  status.libraries.find(({ library }) => library.type === "user")
    ?.committedVersion;

describe.each(ROOTS)("the Web API requests of the $name", ({ start }) => {
  it.effect(
    "go through the window in a first, a changed and a no-change sync, and none through fetch",
    () =>
      Effect.gen(function* () {
        const seeded = withItems(0);
        const reads = yield* start(seeded);
        yield* reads.Refresh();
        const first = yield* reads.SyncStatus();
        seeded.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Changed" });
        yield* reads.Refresh();
        const changed = yield* reads.SyncStatus();
        const before = seeded.api.requests.length;
        yield* reads.Refresh();
        const unchanged = yield* reads.SyncStatus();
        expect(fetchCalls).toEqual([]);
        expect(
          [first, changed, unchanged].map(({ problem }) => problem),
        ).toEqual([null, null, null]);
        expect(userVersion(changed)).toBeGreaterThan(userVersion(first)!);
        expect(userVersion(unchanged)).toBe(userVersion(changed));
        expect(seeded.api.requests.length).toBeGreaterThan(before);
        expect(
          seeded.api.requests.filter(
            ({ headers }) => headers.origin !== undefined,
          ),
        ).toEqual([]);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.effect(
    "run 4 at a time at most",
    () =>
      Effect.gen(function* () {
        const seeded = withItems(600);
        const reads = yield* start(seeded);
        const release = seeded.api.hold(
          (request) => request.query.itemKey !== undefined,
        );
        yield* Effect.addFinalizer(() => Effect.sync(release));
        const syncing = yield* Effect.forkChild(reads.Refresh(), {
          startImmediately: true,
        });
        yield* Effect.promise(() =>
          seeded.api.until((api) => api.inFlight === 4),
        );
        release();
        yield* Fiber.join(syncing);
        expect(fetchCalls).toEqual([]);
        expect(seeded.api.maxInFlight).toBe(4);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.effect(
    "start no new request after StopSync and apply no answer of a request in flight",
    () =>
      Effect.gen(function* () {
        const seeded = withItems(0);
        const reads = yield* start(seeded);
        yield* reads.Refresh();
        const before = yield* reads.SyncStatus();
        const synced = userVersion(before);
        seeded.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Changed before the stop" });
        const release = seeded.api.hold(
          (request) => request.query.itemKey !== undefined,
        );
        yield* Effect.addFinalizer(() => Effect.sync(release));
        const refreshing = yield* Effect.forkChild(
          Effect.exit(reads.Refresh()),
          {
            startImmediately: true,
          },
        );
        yield* Effect.promise(() =>
          seeded.api.until((api) =>
            api.requests.some((request) => request.query.itemKey !== undefined),
          ),
        );
        const { syncId } = yield* reads.SyncStatus();
        const stopped = yield* reads.StopSync({ syncId: syncId! });
        const refreshed = yield* Fiber.join(refreshing);
        expect(stopped).toBe(true);
        expect(refreshed._tag).toBe("Failure");
        const sent = seeded.api.requests.length;
        release();
        yield* Effect.promise(() =>
          seeded.api.until((api) => api.inFlight === 0),
        );
        const status = yield* reads.SyncStatus();
        expect(seeded.api.requests.length).toBe(sent);
        expect(status).toMatchObject({
          syncing: false,
          problem: { _tag: "stopped" },
        });
        expect(userVersion(status)).toBe(synced);
        expect(fetchCalls).toEqual([]);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.effect(
    "start no request of a new sync after StopSync while 4 given-up requests run, until one of them ends",
    () =>
      Effect.gen(function* () {
        const seeded = withItems(600);
        const reads = yield* start(seeded);
        const release = seeded.api.hold(
          (request) => request.query.itemKey !== undefined,
        );
        yield* Effect.addFinalizer(() => Effect.sync(release));
        const first = yield* Effect.forkChild(Effect.exit(reads.Refresh()), {
          startImmediately: true,
        });
        yield* Effect.promise(() =>
          seeded.api.until((api) => api.inFlight === 4),
        );
        const { syncId } = yield* reads.SyncStatus();
        yield* reads.StopSync({ syncId: syncId! });
        yield* Fiber.join(first);
        const sent = seeded.api.requests.length;
        const second = yield* Effect.forkChild(reads.Refresh(), {
          startImmediately: true,
        });
        yield* TestClock.withLive(Effect.sleep(Duration.millis(200)));
        expect(seeded.api.requests.length).toBe(sent);
        release();
        yield* Fiber.join(second);
        const status = yield* reads.SyncStatus();
        expect(status.problem).toBeNull();
        expect(seeded.api.maxInFlight).toBe(4);
        expect(fetchCalls).toEqual([]);
      }).pipe(Effect.scoped),
    30_000,
  );
});
