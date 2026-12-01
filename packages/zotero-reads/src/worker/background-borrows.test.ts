import { it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  References,
  Stream,
} from "effect";
import { describe, expect, vi } from "vitest";

import * as db from "@zotlit/db";

import { Connection } from "./connection.ts";
import type { QueryJobRunner } from "./handlers.ts";
import { layerFullTextItemSearch } from "./item-search.ts";

import { inProcessClient, worksSql } from "#__fixtures__/in-process.ts";
import { SEED } from "#__fixtures__/reads-seed.ts";
import {
  memoryWebApiSource,
  mobileWebApiSource,
  seededApi,
} from "#__fixtures__/web-api.ts";
import { MY_LIBRARY_SCOPE } from "#contract/library-scope.ts";

const ACCOUNT = { userID: 42, username: "reader" } as const;
const KEY_ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const EXTRA_WORKS = 1200;

const workKey = (index: number) => {
  let key = "";
  for (let rest = index, at = 0; at < 7; at++) {
    key = KEY_ALPHABET[rest % KEY_ALPHABET.length] + key;
    rest = Math.floor(rest / KEY_ALPHABET.length);
  }
  return `W${key}`;
};
const LATE_KEY = workKey(EXTRA_WORKS - 1);

const seeded = () =>
  seededApi(
    `${SEED}\n${worksSql(
      Array.from({ length: EXTRA_WORKS }, (_, index) => ({
        itemID: 1000 + index,
        key: workKey(index),
        title: `Background work ${index}`,
        citationKey: `work${index}`,
      })),
    )}`,
    ACCOUNT,
  );

function observedConnection(
  source: Layer.Layer<Connection>,
  reads: () => number,
) {
  const holds: number[] = [];
  let armed: {
    readonly when: () => boolean;
    readonly parked: Deferred.Deferred<void>;
    readonly release: Deferred.Deferred<void>;
  } | null = null;
  const layer = Layer.effect(Connection)(
    Effect.gen(function* () {
      const connection = yield* Connection;
      return {
        ...connection,
        borrow: Effect.gen(function* () {
          const park = armed;
          if (park?.when()) {
            armed = null;
            yield* Deferred.succeed(park.parked, undefined);
            yield* Deferred.await(park.release);
          }
          const client = yield* connection.borrow;
          const before = reads();
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => holds.push(reads() - before)),
          );
          return client;
        }),
      };
    }),
  ).pipe(Layer.provide(source));
  return {
    layer,
    holds,
    parkWhen: (when: () => boolean) =>
      Effect.gen(function* () {
        const parked = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        armed = { when, parked, release };
        return { parked, release };
      }),
  };
}

function captureLogs() {
  const lines: string[] = [];
  const waiters: { text: string; done: Deferred.Deferred<void> }[] = [];
  const logger = Logger.make(({ message }) => {
    const text = Array.isArray(message) ? message.join(" ") : String(message);
    lines.push(text);
    for (const waiter of waiters.filter((entry) => entry.text === text)) {
      waiters.splice(waiters.indexOf(waiter), 1);
      Deferred.doneUnsafe(waiter.done, Exit.void);
    }
  });
  return {
    lines,
    count: (text: string, from = 0) =>
      lines.slice(from).filter((line) => line === text).length,
    next: (text: string) =>
      Effect.sync(() => {
        const done = Deferred.makeUnsafe<void>();
        waiters.push({ text, done });
        return done;
      }),
    provide: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.provideService(References.MinimumLogLevel, "All"),
      ),
  };
}

const webApiSource = (api: ReturnType<typeof seeded>) =>
  memoryWebApiSource(api, { holdBack: "50 millis" });

const PUBLISHED = "Citation lookup published";

describe("background reads over the Web API source", () => {
  it.effect.each(["between two windows", "after the last window"] as const)(
    "a Citation Lookup build holds one borrow for each window, lets a sync commit %s, and publishes only the new library version",
    (at) => {
      const logs = captureLogs();
      return logs.provide(
        Effect.gen(function* () {
          const api = seeded();
          const windows = yield* Effect.acquireDisposable(
            Effect.sync(() => vi.spyOn(db, "getCitekeyWindow")),
          );
          const observed = observedConnection(
            webApiSource(api),
            () => windows.mock.calls.length,
          );
          const reads = yield* inProcessClient(observed.layer, {
            citationWindowSize: 100,
          });
          const first = yield* reads.CitationLookup({
            scope: MY_LIBRARY_SCOPE,
            citekeys: ["main2024"],
          });
          expect(first.citekeys.get("main2024")).toMatchObject({
            kind: "unique",
          });
          const lastWindow = windows.mock.calls.at(-1)![1].throughItemID;
          const library = api.api.library({ type: "user", id: 42 });
          library.updateItem("MAIN2345", {
            citationKey: "renamed2024",
            dateModified: "2025-01-01T00:00:00Z",
          });
          library.updateItem(LATE_KEY, {
            citationKey: "renamedlate",
            dateModified: "2025-01-01T00:00:00Z",
          });
          const since = windows.mock.calls.length;
          const logged = logs.lines.length;
          const { parked, release } = yield* observed.parkWhen(() =>
            at === "between two windows"
              ? windows.mock.calls.length > since
              : windows.mock.calls
                  .slice(since)
                  .some((call) => call[1].throughItemID === lastWindow),
          );
          const lookup = yield* Effect.forkChild(
            reads.CitationLookup({
              scope: { mode: "all" },
              citekeys: ["main2024", "renamed2024", "renamedlate"],
            }),
          );
          yield* Deferred.await(parked);
          yield* reads.Refresh();
          yield* Deferred.succeed(release, undefined);
          const answer = yield* Fiber.join(lookup);
          expect(answer.citekeys.get("main2024")).toEqual({ kind: "missing" });
          expect(answer.citekeys.get("renamed2024")).toMatchObject({
            kind: "unique",
            item: { indexedKey: "MAIN2345" },
          });
          expect(answer.citekeys.get("renamedlate")).toMatchObject({
            kind: "unique",
            item: { indexedKey: LATE_KEY },
          });
          expect(logs.count(PUBLISHED, logged)).toBe(1);
          expect(Math.max(...observed.holds)).toBe(1);
        }).pipe(Effect.scoped),
      );
    },
    30_000,
  );

  it.effect(
    "answers a Citation Lookup with annotation keys from one borrow at a time",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        let held = 0;
        let most = 0;
        const counted = Layer.effect(Connection)(
          Effect.gen(function* () {
            const connection = yield* Connection;
            return {
              ...connection,
              borrow: Effect.acquireRelease(
                Effect.sync(() => {
                  held++;
                  most = Math.max(most, held);
                }),
                () =>
                  Effect.sync(() => {
                    held--;
                  }),
              ).pipe(Effect.andThen(connection.borrow)),
            };
          }),
        ).pipe(Layer.provide(webApiSource(api)));
        const reads = yield* inProcessClient(counted);
        yield* reads.CitationLookup({
          scope: MY_LIBRARY_SCOPE,
          citekeys: ["main2024"],
        });
        most = 0;
        yield* reads.CitationLookup({
          scope: MY_LIBRARY_SCOPE,
          citekeys: ["main2024"],
          annotationKeys: ["ANNO2345"],
        });
        expect(most).toBe(1);
      }).pipe(Effect.scoped),
    30_000,
  );

  it.effect(
    "answers a search issued during an apply from the committed library version, with no second search",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        let probe: Effect.Effect<void> = Effect.void;
        const reads = yield* inProcessClient(
          mobileWebApiSource(api, {
            holdBack: "50 millis",
            slicing: { sliceMillis: 0 },
            betweenSlices: Effect.suspend(() => probe),
          }),
          {
            itemSearch: layerFullTextItemSearch({
              slipTerms: 8,
            }),
          },
        );
        const search = (query: string) =>
          Effect.map(
            reads.SearchItems({ libraryIDs: [1], query, limit: 5 }),
            (hits) =>
              hits.map(
                (hit) =>
                  `${hit.item.key} ${(hit.item.fields as { title?: string }).title}`,
              ),
          );
        const searchResult = yield* search("Main Study");
        expect(searchResult).toContain("MAIN2345 Main Study");
        api.api.library({ type: "user", id: 42 }).updateItem("MAIN2345", {
          title: "Renamed Inquiry",
          dateModified: "2025-01-01T00:00:00Z",
        });
        const applying = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        probe = Effect.andThen(
          Deferred.succeed(applying, undefined),
          Deferred.await(release),
        );
        const refresh = yield* Effect.forkChild(reads.Refresh());
        yield* Deferred.await(applying);
        probe = Effect.void;
        const byOldTitle = yield* Effect.forkChild(search("Main Study"), {
          startImmediately: true,
        });
        const byNewTitle = yield* Effect.forkChild(search("Inquiry"), {
          startImmediately: true,
        });
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(refresh);
        expect(
          (yield* Fiber.join(byOldTitle)).filter((hit) =>
            hit.startsWith("MAIN2345"),
          ),
        ).toEqual([]);
        const byNewTitleResult = yield* Fiber.join(byNewTitle);
        expect(byNewTitleResult).toContain("MAIN2345 Renamed Inquiry");
      }).pipe(Effect.scoped),
    30_000,
  );

  it.effect(
    "a Query Job with no snapshot gives up its borrow after the hold-back, lets a sync commit, and runs again on the new library version",
    () =>
      Effect.gen(function* () {
        const api = seeded();
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let runs = 0;
        const parkedJobs: QueryJobRunner = {
          run: (job, { client }) =>
            Effect.gen(function* () {
              runs++;
              if (runs === 1) {
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(release);
              }
              const [item] = db.getItemsByKey(client, ["MAIN2345"], {
                libraryID: 1,
              });
              return {
                command:
                  (item?.fields as { title?: string } | undefined)?.title ??
                  job.command,
              };
            }),
          answer: () => Stream.empty,
          cancelled: (job) => ({ command: job.command }),
        };
        const reads = yield* inProcessClient(
          memoryWebApiSource(api, { holdBack: 0 }),
          { queryJobs: parkedJobs },
        );
        yield* reads.Libraries({});
        api.api.library({ type: "user", id: 42 }).updateItem("MAIN2345", {
          title: "Renamed Inquiry",
          dateModified: "2025-01-01T00:00:00Z",
        });
        const job = yield* Effect.forkChild(
          reads.ItemQuery({ job: { id: "parked", command: "zotlit:query" } }),
        );
        yield* Deferred.await(started);
        const synced = yield* Effect.forkChild(reads.Refresh());
        const first = yield* Effect.raceFirst(
          Effect.as(Fiber.join(synced), "sync" as const),
          Effect.as(Fiber.join(job), "job" as const),
        );
        yield* Deferred.succeed(release, undefined);
        expect(first).toBe("sync");
        const jobResult = yield* Fiber.join(job);
        expect(jobResult).toEqual({ command: "Renamed Inquiry" });
        expect(runs).toBe(2);
      }).pipe(Effect.scoped),
    30_000,
  );
});
