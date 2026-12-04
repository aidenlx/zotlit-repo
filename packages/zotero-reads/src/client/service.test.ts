import type { ChangeEvent } from "#contract/rpc.ts";
import { it } from "@effect/vitest";
import { Effect, Exit, Fiber, PubSub, Queue, Stream } from "effect";
import { expect } from "vitest";

import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";

import { inProcessClient, memoryOpener } from "#__fixtures__/in-process.ts";
import { readsFixture } from "#__fixtures__/reads.ts";
import { readsUnavailable } from "#client/service.ts";
import { DbUnavailable } from "#contract/rpc.ts";
import { layerRcRef } from "#worker/connection.ts";

const versioned = (open: number) => `
  insert into libraries (libraryID, type, version, clientVersion)
    values (1, 'user', ${open}, 0);
`;

it.effect("answers single reads through the unbound interface", () =>
  Effect.gen(function* () {
    const { open } = memoryOpener(versioned);
    const { service } = yield* readsFixture(inProcessClient(layerRcRef(open)));
    const libraries = yield* service.reads.Libraries({});
    expect(libraries).toMatchObject([{ libraryID: 1, type: "user" }]);
    yield* Stream.runHead(
      Stream.filter(service.changes, (state) => state.state === "ready"),
    );
    expect((yield* service.current).state).toBe("ready");
    expect((yield* service.current).error).toBeNull();
  }),
);

it.effect("publishes the items that a refresh changed", () =>
  Effect.gen(function* () {
    const { open } = memoryOpener(
      (n) => `
        ${versioned(1)}
        insert into items (itemID, libraryID, key, clientDateModified) values
          (1, 1, 'AAAA2345', '2023-01-01 00:00:00'),
          (2, 1, 'BBBB2345', '2024-01-0${n} 00:00:00');
      `,
    );
    const { service } = yield* readsFixture(inProcessClient(layerRcRef(open)));
    yield* service.reads.Libraries({});
    const changed = yield* Stream.filter(
      service.events,
      (event) => event._tag === "changed",
    ).pipe(
      Stream.take(2),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* service.refresh;
    yield* service.refresh;
    expect((yield* Fiber.join(changed)).at(-1)).toEqual({
      _tag: "changed",
      items: ["BBBB2345"],
    });
  }),
);

it.effect(
  "a snapshot holds one connection across a refresh and releases it on scope close",
  () =>
    Effect.gen(function* () {
      const { open, log } = memoryOpener(versioned);
      const { service } = yield* readsFixture(
        inProcessClient(layerRcRef(open)),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const reads = yield* service.snapshot;
          yield* service.refresh;
          expect((yield* reads.Libraries({}))[0]!.version).toBe(1);
          expect((yield* service.reads.Libraries({}))[0]!.version).toBe(2);
          expect(log).toEqual(["open #1", "open #2"]);
        }),
      );
      yield* service.reads.Libraries({});
      expect(log).toContain("close #1");
    }),
);

it.effect(
  "a failed refresh preserves the serving connection and publishes its error",
  () =>
    Effect.gen(function* () {
      const { open } = memoryOpener((n) => (n === 2 ? null : versioned(n)));
      const { service } = yield* readsFixture(
        inProcessClient(layerRcRef(open)),
      );
      yield* Stream.runHead(
        Stream.filter(service.changes, (state) => state.state === "ready"),
      );
      const failure = yield* Stream.runHead(
        Stream.filter(
          service.events,
          (event) => event._tag === "refresh-failed",
        ),
      ).pipe(Effect.forkChild({ startImmediately: true }));
      const exit = yield* Effect.exit(service.refresh);
      expect(Exit.isFailure(exit)).toBe(true);
      const failureResult = yield* Fiber.join(failure);
      expect(failureResult).toMatchObject({
        value: { _tag: "refresh-failed", error: { _tag: "DbUnavailable" } },
      });
      expect((yield* service.current).state).toBe("ready");
      expect((yield* service.current).error).toBeInstanceOf(DbUnavailable);
      expect((yield* service.reads.Libraries({}))[0]!.version).toBe(1);
    }),
);

it.effect(
  "an unreadable source publishes degraded state and fails a snapshot",
  () =>
    Effect.gen(function* () {
      const { open } = memoryOpener(() => null);
      const { service } = yield* readsFixture(
        inProcessClient(layerRcRef(open)),
      );
      yield* Stream.runHead(
        Stream.filter(service.changes, (state) => state.state === "degraded"),
      );
      expect((yield* service.current).state).toBe("degraded");
      expect((yield* service.current).error).toBeInstanceOf(DbUnavailable);
      expect((yield* service.current).error?.message).toBe(
        "source #1 is not readable",
      );
      const exit = yield* Effect.exit(Effect.scoped(service.snapshot));
      expect(Exit.isFailure(exit)).toBe(true);
    }),
);

it.effect(
  "keeps a served client readable through degraded until a degraded event without one",
  () =>
    Effect.gen(function* () {
      const { open } = memoryOpener(versioned);
      const events = yield* PubSub.unbounded<ChangeEvent>();
      const { service } = yield* readsFixture(
        Effect.map(inProcessClient(layerRcRef(open)), (client) => ({
          ...client,
          Changes: (() =>
            Stream.merge(
              client.Changes(),
              Stream.fromPubSub(events),
            )) as typeof client.Changes,
        })),
      );
      const error = DbUnavailable.make({ message: "check failed" });
      const settled = (served: boolean | undefined) =>
        Stream.runHead(
          Stream.filter(
            service.changes,
            (reads) => reads.state === "degraded" && reads.served === served,
          ),
        );

      yield* PubSub.publish(events, { _tag: "degraded", error, served: true });
      yield* settled(true);
      const whileServed = yield* service.current;
      expect(readsUnavailable(whileServed)).toBe(false);

      yield* PubSub.publish(events, { _tag: "degraded", error });
      yield* settled(undefined);
      const afterLoss = yield* service.current;
      expect(readsUnavailable(afterLoss)).toBe(true);
    }),
);

it.effect("degrades when the change stream is lost", () =>
  Effect.gen(function* () {
    const { open } = memoryOpener(versioned);
    const { service } = yield* readsFixture(
      Effect.map(inProcessClient(layerRcRef(open)), (client) => ({
        ...client,
        Changes: ((...args: Parameters<typeof client.Changes>) =>
          Stream.take(
            client.Changes(...args) as Stream.Stream<ChangeEvent>,
            1,
          )) as typeof client.Changes,
      })),
    );
    expect((yield* service.current).state).toBe("degraded");
    expect((yield* service.current).error).toBeInstanceOf(DbUnavailable);
  }),
);

it.effect("reports the Read Mode of each serving connection", () =>
  Effect.gen(function* () {
    const { open } = memoryOpener(versioned);
    let mode: "copy" | "immutable" = "copy";
    const { service } = yield* readsFixture(
      Effect.map(inProcessClient(layerRcRef(open)), (client) => ({
        ...client,
        Changes: ((...args: Parameters<typeof client.Changes>) =>
          Stream.map(
            client.Changes(...args) as Stream.Stream<ChangeEvent>,
            (event) =>
              event._tag === "changed" ||
              (event._tag === "state" && event.state === "ready")
                ? { ...event, readMode: mode }
                : event,
          )) as typeof client.Changes,
      })),
    );
    yield* Stream.runHead(
      Stream.filter(service.changes, (state) => state.state === "ready"),
    );
    expect((yield* service.current).activeReadMode).toBe("copy");
    const changes = yield* Queue.unbounded<string | null>();
    subscribe(service.runtime, Stream.drop(service.changes, 1), (next) =>
      Queue.offerUnsafe(changes, next.activeReadMode),
    );
    mode = "immutable";
    yield* service.refresh;
    const item = yield* Queue.take(changes);
    expect(item).toBe("immutable");
  }),
);

it.effect(
  "closes the connection and change streams when the runtime is disposed",
  () =>
    Effect.gen(function* () {
      const { open, log } = memoryOpener(versioned);
      const { service, runtime } = yield* readsFixture(
        inProcessClient(layerRcRef(open)),
      );
      yield* Stream.runHead(
        Stream.filter(service.changes, (state) => state.state === "ready"),
      );
      const listening = yield* Stream.runDrain(service.changes).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* runtime.disposeEffect;
      yield* Fiber.join(listening);
      expect(log).toEqual(["open #1", "close #1"]);
    }),
);
