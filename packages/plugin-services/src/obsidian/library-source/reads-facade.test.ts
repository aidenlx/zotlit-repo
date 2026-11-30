import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Queue, Scope, Stream } from "effect";

import type {
  ChangeEvent,
  ZoteroReadsClient,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import {
  DbUnavailable,
  ReadTooLarge,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import { ReadRefusalNotice } from "./read-feedback.ts";
import { makeReadsFacade } from "./reads-facade.ts";

const fakeWorker = (events: readonly ChangeEvent[]) =>
  ({
    Changes: () => Stream.concat(Stream.fromIterable(events), Stream.never),
    Libraries: () => Effect.succeed([{ libraryID: 1 }]),
  }) as unknown as ZoteroReadsClient;

const collect = (client: ZoteroReadsClient) =>
  Effect.gen(function* () {
    const seen = yield* Queue.unbounded<string>();
    yield* Stream.runForEach(client.Changes(), (event) =>
      Queue.offer(
        seen,
        event._tag === "state" ? `state:${event.state}` : event._tag,
      ),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    return { next: Queue.take(seen) };
  });

it.effect(
  "starts loading and holds reads until the start decides, answers with the reason while no Worker runs, then forwards the reads and the events of a started Worker",
  () =>
    Effect.gen(function* () {
      const facade = yield* makeReadsFacade();
      const { next } = yield* collect(facade.client);
      expect(yield* next).toBe("state:loading");
      const held = yield* Effect.forkChild(
        Effect.flip(facade.client.Libraries({})),
        { startImmediately: true },
      );
      expect(held.pollUnsafe()).toBeUndefined();
      yield* facade.absent(new DbUnavailable({ message: "no key" }));
      expect(yield* Fiber.join(held)).toMatchObject({ message: "no key" });
      expect(yield* next).toBe("state:degraded");
      expect(yield* facade.client.Ping()).toBeUndefined();

      const worker = yield* Scope.make();
      yield* facade
        .attach(
          fakeWorker([{ _tag: "state", state: "ready", error: null }]),
          new DbUnavailable({ message: "stopped" }),
          Effect.void,
        )
        .pipe(Scope.provide(worker));
      expect([yield* next, yield* next]).toEqual(["state:ready", "changed"]);
      expect(yield* facade.client.Libraries({})).toEqual([{ libraryID: 1 }]);

      yield* Scope.close(worker, Exit.void);
      expect(yield* next).toBe("state:degraded");
      expect(yield* Effect.flip(facade.client.Libraries({}))).toMatchObject({
        message: "stopped",
      });
    }).pipe(Effect.scoped),
);

it.effect("starts a late subscriber with the present state", () =>
  Effect.gen(function* () {
    const facade = yield* makeReadsFacade();
    const { next } = yield* collect(facade.client);
    yield* facade.attach(
      fakeWorker([{ _tag: "state", state: "loading", error: null }]),
      new DbUnavailable({ message: "stopped" }),
      Effect.void,
    );
    expect([yield* next, yield* next]).toEqual([
      "state:loading",
      "state:loading",
    ]);
    const first = yield* Stream.runHead(facade.client.Changes());
    expect(first).toMatchObject({
      value: { _tag: "state", state: "loading" },
    });
  }).pipe(Effect.scoped),
);

it.effect(
  "starts a late subscriber with ready after a loading Worker reports a change, and with degraded after it degrades",
  () =>
    Effect.gen(function* () {
      const facade = yield* makeReadsFacade();
      const { next } = yield* collect(facade.client);
      yield* facade.attach(
        fakeWorker([
          { _tag: "state", state: "loading", error: null },
          { _tag: "changed" },
        ]),
        new DbUnavailable({ message: "stopped" }),
        Effect.void,
      );
      expect([yield* next, yield* next, yield* next]).toEqual([
        "state:loading",
        "state:loading",
        "changed",
      ]);
      expect(yield* Stream.runHead(facade.client.Changes())).toMatchObject({
        value: { _tag: "state", state: "ready", error: null },
      });

      const second = yield* makeReadsFacade();
      const broken = new DbUnavailable({ message: "unreadable" });
      const { next: secondNext } = yield* collect(second.client);
      yield* second.attach(
        fakeWorker([
          { _tag: "state", state: "ready", error: null },
          { _tag: "degraded", error: broken },
        ]),
        new DbUnavailable({ message: "stopped" }),
        Effect.void,
      );
      expect([
        yield* secondNext,
        yield* secondNext,
        yield* secondNext,
        yield* secondNext,
      ]).toEqual(["state:loading", "state:ready", "changed", "degraded"]);
      expect(yield* Stream.runHead(second.client.Changes())).toMatchObject({
        value: { _tag: "state", state: "degraded", error: broken },
      });
    }).pipe(Effect.scoped),
);

it.effect("tells the service when the change stream of the Worker fails", () =>
  Effect.gen(function* () {
    const facade = yield* makeReadsFacade();
    const told = yield* Deferred.make<void>();
    let lost = 0;
    yield* facade.attach(
      {
        Changes: () =>
          Stream.concat(
            Stream.succeed<ChangeEvent>({
              _tag: "state",
              state: "ready",
              error: null,
            }),
            Stream.fail(new DbUnavailable({ message: "transport closed" })),
          ),
      } as unknown as ZoteroReadsClient,
      new DbUnavailable({ message: "stopped" }),
      Effect.sync(() => {
        lost++;
      }).pipe(Effect.andThen(Deferred.succeed(told, undefined))),
    );
    yield* Deferred.await(told);
    expect(lost).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect(
  "answers a stream call in queue mode with the effect that yields a queue, from a started Worker and while no Worker runs",
  () =>
    Effect.gen(function* () {
      const facade = yield* makeReadsFacade();
      yield* facade.absent(new DbUnavailable({ message: "no key" }));
      const asQueue = { asQueue: true } as const;
      const absent = yield* facade.client.Snapshot(undefined, asQueue);
      expect(yield* Effect.flip(Queue.take(absent))).toMatchObject({
        message: "no key",
      });

      const worker = yield* Scope.make();
      yield* facade
        .attach(
          {
            ...fakeWorker([{ _tag: "state", state: "ready", error: null }]),
            Snapshot: (_payload: unknown, options?: { asQueue?: boolean }) =>
              options?.asQueue
                ? Stream.toQueue(Stream.make("snapshot-1"), { capacity: 16 })
                : Stream.make("snapshot-1"),
          } as unknown as ZoteroReadsClient,
          new DbUnavailable({ message: "stopped" }),
          Effect.void,
        )
        .pipe(Scope.provide(worker));
      const changes = yield* facade.client.Changes(undefined, asQueue);
      expect(yield* Queue.take(changes)).toMatchObject({ _tag: "state" });
      const attached = yield* facade.client.Snapshot(undefined, asQueue);
      expect(yield* Queue.take(attached)).toBe("snapshot-1");
      expect(yield* Stream.runCollect(facade.client.Snapshot())).toEqual([
        "snapshot-1",
      ]);
      yield* Scope.close(worker, Exit.void);
    }).pipe(Effect.scoped),
);

it.effect("reports a refused read and keeps the online library ready", () =>
  Effect.gen(function* () {
    const notices: string[] = [];
    const facade = yield* makeReadsFacade(undefined, (error) =>
      Effect.sync(() => {
        notices.push(error.reason);
      }),
    );
    const refusal = new ReadTooLarge({ reason: "record" });
    yield* facade.attach(
      {
        ...fakeWorker([{ _tag: "state", state: "ready", error: null }]),
        TagNames: () => Effect.fail(refusal),
        ItemQuery: () => Effect.fail(refusal),
        QueryAnswer: () => Stream.fail(refusal),
      } as unknown as ZoteroReadsClient,
      new DbUnavailable({ message: "closed" }),
      Effect.void,
    );
    const error = yield* Effect.flip(facade.client.TagNames({ libraryID: 1 }));
    expect(error).toBe(refusal);
    expect(notices).toEqual([]);
    expect(
      yield* Effect.flip(facade.client.TagNames({ libraryID: 1 })).pipe(
        Effect.provideService(ReadRefusalNotice, true),
      ),
    ).toBe(refusal);
    const job = { id: "refused", command: "view" };
    yield* Effect.flip(facade.client.ItemQuery({ job })).pipe(
      Effect.provideService(ReadRefusalNotice, true),
    );
    yield* Effect.flip(
      Stream.runDrain(facade.client.QueryAnswer({ job })),
    ).pipe(Effect.provideService(ReadRefusalNotice, true));
    expect(notices).toEqual(["record"]);
    expect(yield* facade.client.Libraries({})).toEqual([{ libraryID: 1 }]);
    expect(
      yield* Stream.runCollect(facade.client.Changes().pipe(Stream.take(1))),
    ).toMatchObject([{ state: "ready" }]);
  }).pipe(Effect.scoped),
);
