import type { ZoteroReadsClient } from "#contract/rpc.ts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Stream } from "effect";
import { expect } from "vitest";

import { admitReads } from "#contract/admit-reads.ts";
import { ReadTooLarge } from "#contract/db-unavailable.ts";

it.effect("cancels a waiting read before the RPC method makes a payload", () =>
  Effect.gen(function* () {
    const began = yield* Deferred.make<void>();
    const end = yield* Deferred.make<void>();
    let called = 0;
    const raw = {
      ItemType: () => {
        called++;
        return Effect.andThen(
          Deferred.succeed(began, undefined),
          Deferred.await(end),
        );
      },
      Ping: () => Effect.void,
    } as unknown as ZoteroReadsClient;
    const client = admitReads(raw);
    const send = () => client.ItemType({ indexedKey: "MAIN2345" });
    const first = yield* Effect.forkChild(send(), { startImmediately: true });
    yield* Deferred.await(began);
    const second = yield* Effect.forkChild(send(), { startImmediately: true });
    const next = yield* Effect.forkChild(send(), { startImmediately: true });
    yield* client.Ping();
    yield* Fiber.interrupt(next);
    yield* Deferred.succeed(end, undefined);
    yield* Fiber.join(first);
    yield* Fiber.join(second);
    expect(called).toBe(2);
  }),
);

it.effect("pins one snapshot across byte-limited hydration retries", () =>
  Effect.gen(function* () {
    const pages: string[][] = [];
    const leases: string[] = [];
    const raw = {
      ItemHydrationSizes: ({ indexedKeys }: { indexedKeys: string[] }) =>
        Effect.succeed(new Map(indexedKeys.map((k) => [k, 4096]))),
      Snapshot: () => Stream.concat(Stream.make("lease"), Stream.never),
      ItemsByIndexedKeys: ({
        indexedKeys,
        snapshot,
      }: {
        indexedKeys: string[];
        snapshot?: string;
      }) => {
        if (indexedKeys.length > 1)
          return Effect.fail(
            new ReadTooLarge({ reason: "request", maximumItemKeys: 1 }),
          );
        pages.push(indexedKeys);
        leases.push(snapshot!);
        return Effect.succeed(new Map(indexedKeys.map((k) => [k, { key: k }])));
      },
    } as unknown as ZoteroReadsClient;
    const client = admitReads(raw);
    const result = yield* client.ItemsByIndexedKeys({
      indexedKeys: ["A", "B", "A"],
    });
    expect([...result.keys()]).toEqual(["A", "B"]);
    expect(pages).toEqual([["A"], ["B"]]);
    expect(leases).toEqual(["lease", "lease"]);
  }),
);

it.effect("refuses a complete map before hydrating the first page", () =>
  Effect.gen(function* () {
    let reads = 0;
    const raw = {
      Snapshot: () => Stream.concat(Stream.make("lease"), Stream.never),
      ItemHydrationSizes: ({ indexedKeys }: { indexedKeys: string[] }) =>
        Effect.succeed(new Map(indexedKeys.map((key) => [key, 1024 * 1024]))),
      ItemsByIndexedKeys: () => {
        reads++;
        return Effect.succeed(new Map());
      },
    } as unknown as ZoteroReadsClient;
    const client = admitReads(raw);
    const rows = Array.from({ length: 160 }, (_, i) => String(i));
    const answer = yield* Effect.result(
      client.ItemsByIndexedKeys({ indexedKeys: rows }),
    );
    expect(answer._tag).toBe("Failure");
    expect(reads).toBe(0);
  }),
);

it.effect(
  "releases admission when each finite reply queue ends in a shared scope",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const raw = {
          ItemFacets: () => Stream.toQueue(Stream.make([]), { capacity: 0 }),
        } as unknown as ZoteroReadsClient;
        const client = admitReads(raw);
        for (let i = 0; i < 12; i++) {
          const queue = yield* client.ItemFacets(
            { items: [] },
            { asQueue: true },
          );
          yield* Stream.runDrain(Stream.fromQueue(queue));
        }
      }),
    ),
);

it.effect("charges queued query inputs until the Worker answers", () =>
  Effect.gen(function* () {
    const began = yield* Deferred.make<void>();
    const end = yield* Deferred.make<void>();
    let sent = 0;
    const raw = {
      ItemQuery: () => {
        sent++;
        return Effect.andThen(
          Deferred.succeed(began, undefined),
          Deferred.await(end),
        );
      },
    } as unknown as ZoteroReadsClient;
    const client = admitReads(raw);
    const send = () =>
      client.ItemQuery({ job: { id: "x".repeat(1_200_000), command: "view" } });
    const first = yield* Effect.forkChild(send());
    yield* Deferred.await(began);
    expect(yield* Effect.flip(send())).toMatchObject({
      _tag: "ReadTooLarge",
      reason: "queue",
    });
    expect(sent).toBe(1);
    yield* Deferred.succeed(end, undefined);
    yield* Fiber.join(first);
    yield* send();
    expect(sent).toBe(2);
  }),
);

it.effect("cancels an unsent job while both reply slots are occupied", () =>
  Effect.gen(function* () {
    const occupied = yield* Deferred.make<void>();
    const delivered = yield* Deferred.make<void>();
    let sent = 0;
    const raw = {
      ItemQuery: () =>
        Effect.gen(function* () {
          if (++sent === 2) yield* Deferred.succeed(occupied, undefined);
          yield* Deferred.await(delivered);
          return { command: "view" };
        }),
      CancelItemQuery: () => Effect.void,
    } as unknown as ZoteroReadsClient;
    const client = admitReads(raw);
    const send = (id: string) =>
      client.ItemQuery({ job: { id, command: "view" } });
    const replies = yield* Effect.forkChild(
      Effect.all([send("first"), send("second")], { concurrency: "unbounded" }),
    );
    yield* Deferred.await(occupied);
    const queued = yield* Effect.forkChild(send("third"), {
      startImmediately: true,
    });
    yield* client.CancelItemQuery({ id: "third" });
    expect(yield* Fiber.join(queued)).toEqual({
      command: "view",
      cancelled: true,
    });
    expect(sent).toBe(2);
    yield* Deferred.succeed(delivered, undefined);
    yield* Fiber.join(replies);
    yield* send("third");
    expect(sent).toBe(3);
  }),
);
