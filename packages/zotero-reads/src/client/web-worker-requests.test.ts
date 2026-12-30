import type { QueryJobRunner } from "#worker/handlers.ts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import { readFileSync } from "node:fs";
import { describe, expect } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { sqliteEngine } from "@zotlit/search-tokenizer/libraries.ts";
import { fakeHttpClient } from "@zotlit/web-library/fake-zotero-api";

import { startWebWorker } from "./web-worker.ts";

import { SEED } from "#__fixtures__/reads-seed.ts";
import { seededApi, webApiConfig } from "#__fixtures__/web-api.ts";
import { workerChannel } from "#__fixtures__/worker-channel.ts";
import { serveZoteroReadsWeb } from "#worker/serve-web.ts";

const wasm = () => new Uint8Array(readFileSync(sqliteEngine()));

const startReads = (api: ReturnType<typeof seededApi>, budgetBytes?: number) =>
  Effect.gen(function* () {
    const channel = yield* workerChannel;
    serveZoteroReadsWeb(channel.scope, {
      queryJobs: stubService<QueryJobRunner>("QueryJobRunner", {}),
    });
    return yield* startWebWorker(
      {
        code: {
          source: new Blob(["/* worker */"]),
          floor: new Blob(["/* floor */"]),
        },
        wasm: wasm(),
        tokenizerVersion: 1,
      },
      {
        config: webApiConfig(api.key),
        storage: "memory",
        spawn: channel.spawn,
        http: fakeHttpClient(api.api),
        budgetBytes,
      },
    );
  });

describe("the Web Worker client", () => {
  it.effect(
    "answers other requests while a Changes stream is open",
    () =>
      Effect.gen(function* () {
        const api = seededApi(SEED, { userID: 42, username: "reader" });
        const reads = yield* startReads(api);
        const opened = yield* Deferred.make<void>();
        yield* Stream.runForEach(reads.Changes(), () =>
          Deferred.succeed(opened, undefined),
        ).pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Deferred.await(opened);
        const status = yield* reads.SyncStatus();
        expect(status.state).toBeDefined();
        yield* reads.Refresh();
        const libraries = yield* reads.Libraries({});
        expect(libraries.length).toBeGreaterThan(0);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.effect(
    "pushes the download progress of a sync and stops it with StopSync",
    () =>
      Effect.gen(function* () {
        const api = seededApi(SEED, { userID: 42, username: "reader" });
        const reads = yield* startReads(api);
        yield* reads.Refresh();
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { title: "Changed before the stop" });
        const release = api.api.hold(
          (request) => request.query.itemKey !== undefined,
        );
        yield* Effect.addFinalizer(() => Effect.sync(release));
        const pushed: unknown[] = [];
        const expected = { phase: "download", done: 0, total: null };
        const downloading = yield* Deferred.make<void>();
        yield* Stream.runForEach(reads.SyncProgress(), (progress) =>
          Effect.andThen(
            Effect.sync(() => pushed.push(progress)),
            JSON.stringify(progress) === JSON.stringify(expected)
              ? Deferred.succeed(downloading, undefined)
              : Effect.void,
          ),
        ).pipe(Effect.forkScoped({ startImmediately: true }));
        const refreshing = yield* Effect.forkChild(
          Effect.exit(reads.Refresh()),
          {
            startImmediately: true,
          },
        );
        yield* Deferred.await(downloading);
        expect(pushed).toContainEqual(expected);
        const { syncId } = yield* reads.SyncStatus();
        const stopSync = yield* reads.StopSync({ syncId: syncId! });
        expect(stopSync).toBe(true);
        const stopped = yield* Fiber.join(refreshing);
        expect(stopped._tag).toBe("Failure");
        const status = yield* reads.SyncStatus();
        expect(status).toMatchObject({
          syncing: false,
          problem: { _tag: "stopped" },
        });
      }).pipe(Effect.scoped),
    30_000,
  );

  it.effect(
    "sends a failed request again when the host says that the network returned",
    () =>
      Effect.gen(function* () {
        const api = seededApi(SEED, { userID: 42, username: "reader" });
        const reads = yield* startReads(api);
        yield* reads.Refresh();
        const isKeyCheck = (request: { readonly path: string }) =>
          request.path === "/keys/current";
        const sent = api.api.requests.filter(isKeyCheck).length;
        api.api.inject({ match: isKeyCheck, answer: { status: 502 } });
        const refreshing = yield* Effect.forkChild(reads.Refresh(), {
          startImmediately: true,
        });
        while (refreshing.pollUnsafe() === undefined) {
          yield* reads.NetworkReturned();
          yield* TestClock.withLive(Effect.sleep("20 millis"));
        }
        yield* Fiber.join(refreshing);
        expect(api.api.requests.filter(isKeyCheck)).toHaveLength(sent + 2);
      }).pipe(Effect.scoped),
    20_000,
  );

  it.effect(
    "asks for 50 items in one request, as Zotero for iOS and Android do, with a budget of 64 MiB",
    () =>
      Effect.gen(function* () {
        const api = seededApi(SEED, { userID: 42, username: "reader" });
        for (let index = 0; index < 150; index++)
          api.api.user.putItem({
            key: `MANY${String(index).padStart(4, "0")}`,
            itemType: "journalArticle",
          });
        const reads = yield* startReads(api, 64 * 1024 ** 2);
        yield* reads.Refresh();
        const widths = api.api.requests
          .filter((request) => request.query.itemKey !== undefined)
          .map((request) => request.query.itemKey!.split(",").length);
        expect(Math.max(...widths)).toBe(50);
      }).pipe(Effect.scoped),
    30_000,
  );
});
