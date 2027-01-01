import { expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  PubSub,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";
import { TestClock } from "effect/testing";

import { sleepArmed } from "./__fixtures__/library-source.ts";
import type { StreamSignal } from "./schedule.ts";
import { runSyncSchedule } from "./schedule.ts";

const setup = Effect.fn("setup")(function* (options: {
  readonly active: boolean;
  readonly held?: boolean;
  readonly fails?: boolean;
}) {
  const active = yield* SubscriptionRef.make(options.active);
  const signals = yield* Queue.unbounded<StreamSignal>();
  const synced = yield* SubscriptionRef.make(0);
  const online = yield* PubSub.unbounded<void>();
  const started = yield* Queue.unbounded<void>();
  let gate = options.held ? Deferred.makeUnsafe<void>() : null;
  let fails = options.fails ?? false;
  const sync = Effect.gen(function* () {
    yield* Queue.offer(started, undefined);
    if (gate) yield* Deferred.await(gate);
    if (fails) return yield* Effect.fail("offline" as const);
  });
  yield* runSyncSchedule(() => sync, {
    active: SubscriptionRef.changes(active),
    stream: Stream.fromQueue(signals),
    synced: SubscriptionRef.changes(synced),
    networkReturns: Stream.fromPubSub(online),
  }).pipe(Effect.forkScoped({ startImmediately: true }));
  const settled = Effect.gen(function* () {
    while ((yield* Queue.size(signals)) > 0) yield* Effect.yieldNow;
    for (let turn = 0; turn < 10; turn++) yield* Effect.yieldNow;
  });
  return {
    active,
    networkReturns: PubSub.publish(online, undefined),
    syncedElsewhere: SubscriptionRef.update(synced, (count) => count + 1),
    signal: (signal: StreamSignal) =>
      Effect.andThen(Queue.offer(signals, signal), settled),
    started: Queue.take(started),
    startsNow: Effect.andThen(
      settled,
      Effect.map(Queue.clear(started), (starts) => starts.length),
    ),
    quiet: Effect.andThen(
      settled,
      Effect.map(Queue.size(started), (size) => expect(size).toBe(0)),
    ),
    hold: Effect.sync(() => {
      gate = Deferred.makeUnsafe<void>();
    }),
    release: Effect.suspend(() => {
      const held = gate;
      gate = null;
      return held ? Deferred.succeed(held, undefined) : Effect.void;
    }),
    succeed: Effect.sync(() => {
      fails = false;
    }),
    fail: Effect.sync(() => {
      fails = true;
    }),
  };
});

it.effect(
  "runs the first sync at start, also while the user is not active",
  () =>
    Effect.gen(function* () {
      const schedule = yield* setup({ active: false });
      yield* schedule.started;
      yield* schedule.signal("subscribed");
      yield* TestClock.adjust("3 hours");
      yield* schedule.quiet;
    }).pipe(Effect.scoped),
);

it.effect("starts a sync at once on a change while the user is active", () =>
  Effect.gen(function* () {
    const schedule = yield* setup({ active: true });
    yield* schedule.started;
    yield* schedule.signal("subscribed");
    yield* schedule.quiet;
    yield* schedule.signal("changed");
    yield* schedule.started;
    yield* schedule.quiet;
  }).pipe(Effect.scoped),
);

it.effect(
  "makes one more sync after the running sync for all the changes that arrive during it",
  () =>
    Effect.gen(function* () {
      const schedule = yield* setup({ active: true, held: true });
      yield* schedule.started;
      yield* schedule.signal("subscribed");
      yield* schedule.signal("changed");
      yield* schedule.signal("changed");
      yield* schedule.signal("changed");
      yield* schedule.quiet;
      yield* schedule.release;
      yield* schedule.started;
      yield* schedule.quiet;
    }).pipe(Effect.scoped),
);

it.effect("keeps a due sync until the user is active again", () =>
  Effect.gen(function* () {
    const schedule = yield* setup({ active: false });
    yield* schedule.started;
    yield* schedule.signal("subscribed");
    yield* schedule.signal("changed");
    yield* TestClock.adjust("2 hours");
    yield* schedule.quiet;
    yield* SubscriptionRef.set(schedule.active, true);
    yield* schedule.started;
    yield* schedule.quiet;
  }).pipe(Effect.scoped),
);

it.effect(
  "makes a sync due each 60 minutes while the stream is not subscribed, and none while it is",
  () =>
    Effect.gen(function* () {
      const schedule = yield* setup({ active: true });
      yield* schedule.started;
      yield* sleepArmed("60 minutes");
      yield* TestClock.adjust("59 minutes");
      yield* schedule.quiet;
      yield* TestClock.adjust("1 minute");
      yield* schedule.started;
      yield* sleepArmed("60 minutes");
      yield* TestClock.adjust("60 minutes");
      yield* schedule.started;
      yield* schedule.signal("subscribed");
      yield* TestClock.adjust("3 hours");
      yield* schedule.quiet;
      yield* schedule.signal("unsubscribed");
      yield* sleepArmed("60 minutes");
      yield* TestClock.adjust("60 minutes");
      yield* schedule.started;
    }).pipe(Effect.scoped),
);

it.effect(
  "makes one sync due at the return of a user who was away for hours with no stream",
  () =>
    Effect.gen(function* () {
      const schedule = yield* setup({ active: false });
      yield* schedule.started;
      yield* TestClock.adjust("5 hours");
      yield* schedule.quiet;
      yield* SubscriptionRef.set(schedule.active, true);
      yield* schedule.started;
      yield* schedule.quiet;
    }).pipe(Effect.scoped),
);

it.effect("makes one more sync due 5 minutes after a sync that failed", () =>
  Effect.gen(function* () {
    const schedule = yield* setup({ active: true, fails: true });
    yield* schedule.started;
    yield* schedule.signal("subscribed");
    yield* sleepArmed("5 minutes");
    yield* TestClock.adjust("4 minutes");
    yield* schedule.quiet;
    yield* schedule.succeed;
    yield* TestClock.adjust("1 minute");
    yield* schedule.started;
    yield* TestClock.adjust("1 hour");
    yield* schedule.quiet;
  }).pipe(Effect.scoped),
);

it.effect(
  "makes no sync due after a failed sync when another sync succeeds within the 5 minutes",
  () =>
    Effect.gen(function* () {
      const schedule = yield* setup({ active: true, fails: true });
      yield* schedule.started;
      yield* schedule.signal("subscribed");
      yield* sleepArmed("5 minutes");
      yield* TestClock.adjust("2 minutes");
      yield* schedule.syncedElsewhere;
      yield* TestClock.adjust("1 hour");
      yield* schedule.quiet;
    }).pipe(Effect.scoped),
);

it.effect(
  "makes one more sync after a later sync for the changes that arrive during it",
  () =>
    Effect.gen(function* () {
      const schedule = yield* setup({ active: true });
      yield* schedule.started;
      yield* schedule.signal("subscribed");
      yield* schedule.hold;
      yield* schedule.signal("changed");
      yield* schedule.started;
      yield* schedule.signal("changed");
      yield* schedule.signal("changed");
      yield* schedule.quiet;
      yield* schedule.release;
      yield* schedule.started;
      yield* schedule.quiet;
    }).pipe(Effect.scoped),
);

it.effect(
  "waits 5, 10, 20, 40, 60 and 60 minutes before the recovery syncs while each sync fails",
  () =>
    Effect.gen(function* () {
      const schedule = yield* setup({ active: true, fails: true });
      yield* schedule.started;
      yield* schedule.signal("subscribed");
      for (const minutes of [5, 10, 20, 40, 60, 60]) {
        yield* sleepArmed(`${minutes} minutes`);
        yield* TestClock.adjust(`${minutes - 1} minutes`);
        yield* schedule.quiet;
        yield* TestClock.adjust("1 minute");
        yield* schedule.started;
      }
    }).pipe(Effect.scoped),
);

it.effect(
  "starts no second recovery for a sync that fails while a recovery waits",
  () =>
    Effect.gen(function* () {
      const schedule = yield* setup({ active: true, fails: true });
      yield* schedule.started;
      yield* schedule.signal("subscribed");
      yield* sleepArmed("5 minutes");
      yield* TestClock.adjust("2 minutes");
      yield* schedule.signal("changed");
      yield* schedule.started;
      yield* TestClock.adjust("3 minutes");
      yield* schedule.started;
      yield* sleepArmed("20 minutes");
      yield* TestClock.adjust("19 minutes");
      yield* schedule.quiet;
      yield* TestClock.adjust("1 minute");
      yield* schedule.started;
    }).pipe(Effect.scoped),
);

it.effect(
  "waits 20 minutes after the third failed sync in a row, also when a sync failed while the recovery waited",
  () =>
    Effect.gen(function* () {
      const schedule = yield* setup({ active: true, fails: true });
      yield* schedule.started;
      yield* schedule.signal("subscribed");
      yield* TestClock.adjust("1 minute");
      yield* schedule.signal("changed");
      yield* schedule.started;
      yield* schedule.hold;
      yield* TestClock.adjust("4 minutes");
      yield* schedule.started;
      yield* TestClock.adjust("1 minute");
      yield* schedule.release;
      yield* schedule.quiet;
      const starts: number[] = [];
      for (let minute = 7; minute <= 30; minute++) {
        yield* TestClock.adjust("1 minute");
        if ((yield* schedule.startsNow) > 0) starts.push(minute);
      }
      expect(starts).toEqual([26]);
    }).pipe(Effect.scoped),
);

it.effect("waits 5 minutes again for the recovery after a good sync", () =>
  Effect.gen(function* () {
    const schedule = yield* setup({ active: true, fails: true });
    yield* schedule.started;
    yield* schedule.signal("subscribed");
    yield* sleepArmed("5 minutes");
    yield* TestClock.adjust("5 minutes");
    yield* schedule.started;
    yield* schedule.succeed;
    yield* schedule.signal("changed");
    yield* schedule.started;
    yield* TestClock.adjust("1 hour");
    yield* schedule.quiet;
    yield* schedule.fail;
    yield* schedule.signal("changed");
    yield* schedule.started;
    yield* sleepArmed("5 minutes");
    yield* TestClock.adjust("5 minutes");
    yield* schedule.started;
  }).pipe(Effect.scoped),
);

it.effect(
  "starts the recovery sync when the network returns, and at most one in 10 seconds while it comes and goes",
  () =>
    Effect.gen(function* () {
      const schedule = yield* setup({ active: true, fails: true });
      yield* schedule.started;
      yield* sleepArmed("5 minutes");
      yield* TestClock.adjust("3 seconds");
      const starts: number[] = [];
      for (let second = 0; second <= 20; second++) {
        yield* schedule.networkReturns;
        if ((yield* schedule.startsNow) > 0) starts.push(second);
        yield* TestClock.adjust("1 second");
      }
      expect(starts).toEqual([0, 10, 20]);
    }).pipe(Effect.scoped),
);
