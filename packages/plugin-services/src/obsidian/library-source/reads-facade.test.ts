import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Queue, Scope, Stream } from "effect";

import {
  clientOf,
  overridingClient,
} from "@zotlit/zotero-reads/__fixtures__/reads.ts";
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
  clientOf({
    Changes: () => Stream.concat(Stream.fromIterable(events), Stream.never),
    Libraries: () => Effect.succeed([{ libraryID: 1 }]),
  });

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
      const nextResult = yield* next;
      expect(nextResult).toBe("state:loading");
      const held = yield* Effect.forkChild(
        Effect.flip(facade.client.Libraries({})),
        { startImmediately: true },
      );
      expect(held.pollUnsafe()).toBeUndefined();
      yield* facade.absent(DbUnavailable.make({ message: "no key" }));
      const heldResult = yield* Fiber.join(held);
      expect(heldResult).toMatchObject({ message: "no key" });
      const afterAbsent = yield* next;
      expect(afterAbsent).toBe("state:degraded");
      const ping = yield* facade.client.Ping();
      expect(ping).toBeUndefined();

      const worker = yield* Scope.make();
      yield* facade
        .attach(
          fakeWorker([{ _tag: "state", state: "ready", error: null }]),
          DbUnavailable.make({ message: "stopped" }),
          Effect.void,
        )
        .pipe(Scope.provide(worker));
      expect([yield* next, yield* next]).toEqual(["state:ready", "changed"]);
      const libraries = yield* facade.client.Libraries({});
      expect(libraries).toEqual([{ libraryID: 1 }]);

      yield* Scope.close(worker, Exit.void);
      const afterClose = yield* next;
      expect(afterClose).toBe("state:degraded");
      const error = yield* Effect.flip(facade.client.Libraries({}));
      expect(error).toMatchObject({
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
      DbUnavailable.make({ message: "stopped" }),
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
        DbUnavailable.make({ message: "stopped" }),
        Effect.void,
      );
      expect([yield* next, yield* next, yield* next]).toEqual([
        "state:loading",
        "state:loading",
        "changed",
      ]);
      const head = yield* Stream.runHead(facade.client.Changes());
      expect(head).toMatchObject({
        value: { _tag: "state", state: "ready", error: null },
      });

      const second = yield* makeReadsFacade();
      const broken = DbUnavailable.make({ message: "unreadable" });
      const { next: secondNext } = yield* collect(second.client);
      yield* second.attach(
        fakeWorker([
          { _tag: "state", state: "ready", error: null },
          { _tag: "degraded", error: broken },
        ]),
        DbUnavailable.make({ message: "stopped" }),
        Effect.void,
      );
      expect([
        yield* secondNext,
        yield* secondNext,
        yield* secondNext,
        yield* secondNext,
      ]).toEqual(["state:loading", "state:ready", "changed", "degraded"]);
      const secondHead = yield* Stream.runHead(second.client.Changes());
      expect(secondHead).toMatchObject({
        value: { _tag: "state", state: "degraded", error: broken },
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "starts a late subscriber with the served flag of a degraded Worker",
  () =>
    Effect.gen(function* () {
      const facade = yield* makeReadsFacade();
      const broken = DbUnavailable.make({ message: "check failed" });
      yield* facade.attach(
        fakeWorker([
          { _tag: "state", state: "ready", error: null },
          { _tag: "degraded", error: broken, served: true },
        ]),
        DbUnavailable.make({ message: "stopped" }),
        Effect.void,
      );
      const head = yield* Stream.runHead(facade.client.Changes());
      expect(head).toMatchObject({
        value: {
          _tag: "state",
          state: "degraded",
          error: broken,
          served: true,
        },
      });
    }).pipe(Effect.scoped),
);

it.effect("tells the service when the change stream of the Worker fails", () =>
  Effect.gen(function* () {
    const facade = yield* makeReadsFacade();
    const told = yield* Deferred.make<void>();
    let lost = 0;
    yield* facade.attach(
      clientOf({
        Changes: () =>
          Stream.concat(
            Stream.succeed<ChangeEvent>({
              _tag: "state",
              state: "ready",
              error: null,
            }),
            Stream.fail(DbUnavailable.make({ message: "transport closed" })),
          ),
      }),
      DbUnavailable.make({ message: "stopped" }),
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
      yield* facade.absent(DbUnavailable.make({ message: "no key" }));
      const asQueue = { asQueue: true } as const;
      const absent = yield* facade.client.Snapshot(undefined, asQueue);
      const error = yield* Effect.flip(Queue.take(absent));
      expect(error).toMatchObject({
        message: "no key",
      });

      const worker = yield* Scope.make();
      yield* facade
        .attach(
          overridingClient(
            fakeWorker([{ _tag: "state", state: "ready", error: null }]),
            {
              Snapshot: (_payload: unknown, options?: { asQueue?: boolean }) =>
                options?.asQueue
                  ? Stream.toQueue(Stream.make("snapshot-1"), { capacity: 16 })
                  : Stream.make("snapshot-1"),
            },
          ),
          DbUnavailable.make({ message: "stopped" }),
          Effect.void,
        )
        .pipe(Scope.provide(worker));
      const changes = yield* facade.client.Changes(undefined, asQueue);
      const item = yield* Queue.take(changes);
      expect(item).toMatchObject({ _tag: "state" });
      const attached = yield* facade.client.Snapshot(undefined, asQueue);
      const attachedSnapshot = yield* Queue.take(attached);
      expect(attachedSnapshot).toBe("snapshot-1");
      const items = yield* Stream.runCollect(facade.client.Snapshot());
      expect(items).toEqual(["snapshot-1"]);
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
    const refusal = ReadTooLarge.make({ reason: "record" });
    yield* facade.attach(
      overridingClient(
        fakeWorker([{ _tag: "state", state: "ready", error: null }]),
        {
          TagNames: () => Effect.fail(refusal),
          ItemQuery: () => Effect.fail(refusal),
          QueryAnswer: () => Stream.fail(refusal),
        },
      ),
      DbUnavailable.make({ message: "closed" }),
      Effect.void,
    );
    const error = yield* Effect.flip(facade.client.TagNames({ libraryID: 1 }));
    expect(error).toBe(refusal);
    expect(notices).toEqual([]);
    const errorResult = yield* Effect.flip(
      facade.client.TagNames({ libraryID: 1 }),
    ).pipe(Effect.provideService(ReadRefusalNotice, true));
    expect(errorResult).toBe(refusal);
    const job = { id: "refused", command: "view" };
    yield* Effect.flip(facade.client.ItemQuery({ job })).pipe(
      Effect.provideService(ReadRefusalNotice, true),
    );
    yield* Effect.flip(
      Stream.runDrain(facade.client.QueryAnswer({ job })),
    ).pipe(Effect.provideService(ReadRefusalNotice, true));
    expect(notices).toEqual(["record"]);
    const libraries = yield* facade.client.Libraries({});
    expect(libraries).toEqual([{ libraryID: 1 }]);
    const items = yield* Stream.runCollect(
      facade.client.Changes().pipe(Stream.take(1)),
    );
    expect(items).toMatchObject([{ state: "ready" }]);
  }).pipe(Effect.scoped),
);
