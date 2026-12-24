import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { ReaderKind } from "./read-gate.ts";
import { makeReadGate, nextTurn } from "./read-gate.ts";

const started = { startImmediately: true } as const;

type Gate = Effect.Success<typeof makeReadGate>;

const hold = <A>(enter: Effect.Effect<A, never, Scope.Scope>) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const entered = yield* Scope.provide(enter, scope);
    return { entered, leave: Scope.close(scope, Exit.void) };
  });

/** The test clock lets the other fibers run for two yields before it moves. */
const settled = TestClock.adjust("1 millis");

const writing = (gate: Gate, order: string[]) =>
  gate
    .exclusive(Effect.sync(() => order.push("apply")))
    .pipe(Effect.forkChild(started));

const reading = (gate: Gate, order: string[], name: string) =>
  Effect.scoped(
    Effect.andThen(
      gate.enterBrief,
      Effect.sync(() => order.push(name)),
    ),
  ).pipe(Effect.forkChild(started));

describe("who runs next", () => {
  const present = (...readers: [number, ReaderKind][]) => new Map(readers);

  it.each([
    {
      name: "a reader that was in finishes first",
      readers: present([1, "brief"], [2, "yielding"]),
      asked: [1],
      next: "readers",
    },
    {
      name: "a writer runs when nobody is in",
      readers: present(),
      asked: [1],
      next: "writer",
    },
    {
      name: "readers that came later and leave by themselves do not stop a writer",
      readers: present([2, "brief"], [3, "yielding"]),
      asked: [1],
      next: "close",
    },
    {
      name: "the gate stays open for a later reader that waits for the window",
      readers: present([2, "held"], [3, "yielding"]),
      asked: [1],
      next: "ask-again",
    },
  ])("$name", ({ readers, asked, next }) => {
    expect(nextTurn(readers, new Set(asked))).toBe(next);
  });
});

describe("the read gate", () => {
  it.effect(
    "gives readers that follow each other with no gap at most one step inside each, and still ends the steps",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeReadGate;
        let steps = 0;
        const inside: number[] = [];
        const building = yield* Effect.gen(function* () {
          while (steps < 10) {
            yield* gate.turn;
            steps++;
          }
        }).pipe(Effect.forkChild);
        const nextReader: Effect.Effect<void> = Effect.gen(function* () {
          yield* gate.enterBrief;
          const before = steps;
          for (const _read of Array.from({ length: 30 }))
            yield* Effect.yieldNow;
          const next = yield* Effect.forkChild(nextReader, started);
          inside.push(steps - before);
          return next;
        }).pipe(
          Effect.scoped,
          Effect.flatMap((next) => Fiber.join(next)),
        );
        const readers = yield* Effect.forkChild(nextReader, started);
        yield* Fiber.join(building);
        yield* Fiber.interrupt(readers);
        expect(inside.length).toBeGreaterThan(5);
        expect(Math.max(...inside)).toBe(1);
      }),
  );

  it.effect(
    "lets a started reader borrow again while a writer waits, then runs the writer",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeReadGate;
        const order: string[] = [];
        const outer = yield* hold(gate.enterYielding);
        const writer = yield* writing(gate, order);
        const nested = yield* reading(gate, order, "nested read");
        yield* Fiber.join(nested);
        expect(gate.waiting()).toBe(true);
        yield* outer.leave;
        yield* Fiber.join(writer);
        expect(order).toEqual(["nested read", "apply"]);
        expect(Deferred.isDoneUnsafe(outer.entered)).toBe(false);
      }),
  );

  it.effect(
    "revokes a later reader and holds new ones back once the started ones have left",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeReadGate;
        const order: string[] = [];
        const first = yield* hold(gate.enterBrief);
        const writer = yield* writing(gate, order);
        const later = yield* hold(gate.enterYielding);
        yield* first.leave;
        yield* Deferred.await(later.entered);
        const waiting = yield* reading(gate, order, "new read");
        yield* settled;
        expect(order).toEqual([]);
        yield* later.leave;
        yield* Fiber.join(writer);
        yield* Fiber.join(waiting);
        expect(order).toEqual(["apply", "new read"]);
      }),
  );

  it.effect(
    "keeps the gate open for a reader that waits for the window, and tells the writer that it is blocked",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeReadGate;
        const order: string[] = [];
        const pinned = yield* hold(gate.enter);
        const writer = yield* gate
          .exclusive(
            Effect.sync(() => order.push("apply")),
            () => order.push("blocked"),
          )
          .pipe(Effect.forkChild(started));
        const read = yield* reading(gate, order, "read");
        yield* Fiber.join(read);
        yield* pinned.leave;
        yield* Fiber.join(writer);
        expect(order).toEqual(["blocked", "read", "apply"]);
      }),
  );

  it.effect(
    "counts the closed time from the moment that new readers wait",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeReadGate;
        const first = yield* hold(gate.enterBrief);
        const writer = yield* gate
          .exclusiveTimed((closedMillis) =>
            Effect.andThen(
              Effect.sleep("10 millis"),
              Effect.sync(closedMillis),
            ),
          )
          .pipe(Effect.forkChild(started));
        yield* TestClock.adjust("300 millis");
        yield* first.leave;
        yield* settled;
        yield* TestClock.adjust("10 millis");
        const closed = yield* Fiber.join(writer);
        expect(closed).toBe(10);
      }),
  );

  it.effect("lets readers in again after a step that fails", () =>
    Effect.gen(function* () {
      const gate = yield* makeReadGate;
      const exit = yield* Effect.exit(gate.exclusive(Effect.fail("full")));
      expect(Exit.isFailure(exit)).toBe(true);
      yield* Effect.scoped(gate.enter);
    }),
  );

  it.effect("goes on when a reader is cancelled, and when a writer is", () =>
    Effect.gen(function* () {
      const gate = yield* makeReadGate;
      const reader = yield* Effect.scoped(
        Effect.andThen(gate.enterBrief, Effect.never),
      ).pipe(Effect.forkChild(started));
      const cancelled = yield* gate
        .exclusive(Effect.void)
        .pipe(Effect.forkChild(started));
      const step = yield* gate.turn.pipe(Effect.forkChild(started));
      yield* settled;
      yield* Fiber.interrupt(cancelled);
      expect(gate.waiting()).toBe(false);
      yield* Fiber.interrupt(reader);
      yield* Fiber.join(step);
      yield* Effect.scoped(gate.enter);
    }),
  );
});
