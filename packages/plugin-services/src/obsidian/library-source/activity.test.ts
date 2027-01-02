import { expect, it } from "@effect/vitest";
import { Effect, Queue, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";

import { userActivity } from "./activity.ts";

const watch = Effect.fn("watch")(function* (focused: boolean) {
  const focus = yield* SubscriptionRef.make(focused);
  const input = yield* Queue.unbounded<void>();
  const seen = yield* Queue.unbounded<boolean>();
  yield* Stream.runForEach(
    userActivity(SubscriptionRef.changes(focus), Stream.fromQueue(input)),
    (active) => Queue.offer(seen, active),
  ).pipe(Effect.forkScoped({ startImmediately: true }));
  return {
    focus,
    input: Effect.gen(function* () {
      yield* Queue.offer(input, undefined);
      while ((yield* Queue.size(input)) > 0) yield* Effect.yieldNow;
      yield* Effect.yieldNow;
    }),
    next: (active: boolean) =>
      Effect.map(Queue.take(seen), (taken) => expect(taken).toBe(active)),
    quiet: Effect.map(Queue.size(seen), (size) => expect(size).toBe(0)),
  };
});

it.effect(
  "counts the user active from the start while a window has focus, until 15 minutes pass with no key or pointer input",
  () =>
    Effect.gen(function* () {
      const user = yield* watch(true);
      yield* user.next(true);
      yield* TestClock.adjust("10 minutes");
      yield* user.input;
      yield* TestClock.adjust("14 minutes");
      yield* user.quiet;
      yield* TestClock.adjust("1 minute");
      yield* user.next(false);
    }).pipe(Effect.scoped),
);

it.effect(
  "counts the user active again at the first input after an idle time",
  () =>
    Effect.gen(function* () {
      const user = yield* watch(true);
      yield* user.next(true);
      yield* TestClock.adjust("2 hours");
      yield* user.next(false);
      yield* user.input;
      yield* user.next(true);
    }).pipe(Effect.scoped),
);

it.effect(
  "counts the user active again when the focus returns after more than 15 minutes away, before any input",
  () =>
    Effect.gen(function* () {
      const user = yield* watch(true);
      yield* user.next(true);
      yield* SubscriptionRef.set(user.focus, false);
      yield* user.next(false);
      yield* TestClock.adjust("20 minutes");
      yield* SubscriptionRef.set(user.focus, true);
      yield* user.next(true);
      yield* TestClock.adjust("15 minutes");
      yield* user.next(false);
    }).pipe(Effect.scoped),
);

it.effect(
  "counts the user inactive while no window has focus, whatever the input",
  () =>
    Effect.gen(function* () {
      const user = yield* watch(false);
      yield* user.next(false);
      yield* user.input;
      yield* user.quiet;
      yield* SubscriptionRef.set(user.focus, true);
      yield* user.next(true);
      yield* SubscriptionRef.set(user.focus, false);
      yield* user.next(false);
    }).pipe(Effect.scoped),
);
