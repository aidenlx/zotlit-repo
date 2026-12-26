import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { Presence } from "./read-gate.ts";
import { makeReadGate, nextTurn, WINDOW_PACED_HOLD } from "./read-gate.ts";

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
      gate.enter("worker-paced"),
      Effect.sync(() => order.push(name)),
    ),
  ).pipe(Effect.forkChild(started));

describe("who runs next", () => {
  const present = (...readers: [number, Presence][]) => new Map(readers);

  it.each([
    {
      name: "a reader that was in finishes first",
      readers: present([1, "worker-paced"], [2, "revocable"]),
      presentAtAsk: [1],
      next: "wait",
    },
    {
      name: "a writer runs when nobody is in",
      readers: present(),
      presentAtAsk: [1],
      next: "run",
    },
    {
      name: "readers that came later and leave by themselves do not stop a writer",
      readers: present([2, "worker-paced"], [3, "revocable"]),
      presentAtAsk: [1],
      next: "close-gate",
    },
    {
      name: "the gate stays open for a later reader that waits for the window, and holds back new ones",
      readers: present([2, "window-paced"], [3, "revocable"]),
      presentAtAsk: [1],
      next: "hold-window-paced",
    },
  ])("$name", ({ readers, presentAtAsk, next }) => {
    expect(nextTurn(readers, new Set(presentAtAsk))).toBe(next);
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
            yield* gate.buildTurn;
            steps++;
          }
        }).pipe(Effect.forkChild);
        const nextReader: Effect.Effect<void> = Effect.gen(function* () {
          yield* gate.enter("worker-paced");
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
        const outer = yield* hold(gate.enterRevocable);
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
        const first = yield* hold(gate.enter("worker-paced"));
        const writer = yield* writing(gate, order);
        const later = yield* hold(gate.enterRevocable);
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
        const pinned = yield* hold(gate.enter("window-paced"));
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
        const first = yield* hold(gate.enter("worker-paced"));
        const writer = yield* gate
          .exclusiveTimed(({ millis }) =>
            Effect.andThen(Effect.sleep("10 millis"), Effect.sync(millis)),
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

  it.effect(
    "answers readers in the part of a step that lets them in, waits for them after it, and counts only the closed time",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeReadGate;
        const order: string[] = [];
        const writer = yield* gate
          .exclusiveTimed(({ letReadersIn, millis }) =>
            Effect.gen(function* () {
              yield* letReadersIn(Effect.sleep("50 millis"));
              yield* Effect.sleep("10 millis");
              order.push("commit");
              return millis();
            }),
          )
          .pipe(Effect.forkChild(started));
        const during = yield* reading(gate, order, "during");
        yield* Fiber.join(during);
        const long = yield* hold(gate.enter("worker-paced"));
        yield* TestClock.adjust("50 millis");
        const later = yield* hold(gate.enter("worker-paced"));
        yield* long.leave;
        yield* settled;
        const after = yield* reading(gate, order, "after");
        yield* TestClock.adjust("20 millis");
        expect(order).toEqual(["during"]);
        yield* later.leave;
        yield* settled;
        yield* TestClock.adjust("10 millis");
        const closedMillis = yield* Fiber.join(writer);
        expect(closedMillis).toBeLessThan(40);
        yield* Fiber.join(after);
        expect(order).toEqual(["during", "commit", "after"]);
      }),
  );

  it.effect(
    "waits for the readers of a part that is interrupted before the step ends",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeReadGate;
        const order: string[] = [];
        const writer = yield* gate
          .exclusiveTimed(({ letReadersIn }) =>
            letReadersIn(Effect.interruptible(Effect.never)).pipe(
              Effect.ensuring(Effect.sync(() => order.push("rollback"))),
            ),
          )
          .pipe(Effect.forkChild(started));
        const reader = yield* hold(gate.enter("worker-paced"));
        const stopping = yield* Fiber.interrupt(writer).pipe(
          Effect.forkChild(started),
        );
        yield* settled;
        expect(order).toEqual([]);
        yield* reader.leave;
        yield* Fiber.join(stopping);
        expect(order).toEqual(["rollback"]);
      }),
  );

  it.effect("lets readers in again after a step that fails", () =>
    Effect.gen(function* () {
      const gate = yield* makeReadGate;
      const exit = yield* Effect.exit(gate.exclusive(Effect.fail("full")));
      expect(Exit.isFailure(exit)).toBe(true);
      yield* Effect.scoped(gate.enter("worker-paced"));
    }),
  );

  it.effect(
    "goes on when the reader that it waits for is cancelled, and when a writer is",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeReadGate;
        const reader = yield* Effect.scoped(
          Effect.andThen(gate.enter("worker-paced"), Effect.never),
        ).pipe(Effect.forkChild(started));
        const cancelled = yield* gate
          .exclusive(Effect.void)
          .pipe(Effect.forkChild(started));
        const step = yield* gate.buildTurn.pipe(Effect.forkChild(started));
        yield* settled;
        yield* Fiber.interrupt(cancelled);
        expect(gate.waiting()).toBe(false);
        yield* settled;
        expect(step.pollUnsafe()).toBeUndefined();
        yield* Fiber.interrupt(reader);
        yield* Fiber.join(step);
        yield* Effect.scoped(gate.enter("worker-paced"));
      }),
  );

  it.effect(
    "keeps a build step out of a search that has not entered yet, and lets an exclusive step go before it",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeReadGate;
        const order: string[] = [];
        const request = yield* hold(gate.countRequest);
        const step = yield* gate.buildTurn.pipe(
          Effect.andThen(Effect.sync(() => order.push("step"))),
          Effect.forkChild(started),
        );
        yield* settled;
        const writer = yield* writing(gate, order);
        yield* Fiber.join(writer);
        yield* settled;
        expect(order).toEqual(["apply"]);
        yield* request.leave;
        yield* Fiber.join(step);
        expect(order).toEqual(["apply", "step"]);
      }),
  );

  it.effect(
    "ends a writer beside window-paced readers that overlap without a gap",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeReadGate;
        const reader = Effect.scoped(
          Effect.andThen(
            gate.enter("window-paced"),
            Effect.sleep("150 millis"),
          ),
        );
        const readers = yield* Effect.forever(
          Effect.andThen(
            Effect.forkChild(reader, started),
            Effect.sleep("100 millis"),
          ),
        ).pipe(Effect.forkChild(started));
        yield* TestClock.adjust("50 millis");
        const order: string[] = [];
        const writer = yield* writing(gate, order);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(writer);
        expect(order).toEqual(["apply"]);
        yield* Fiber.interrupt(readers);
      }),
  );

  it.effect(
    "lets a window-paced reader borrow again after the hold, so that a writer cannot stop both",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeReadGate;
        const order: string[] = [];
        const first = yield* hold(gate.enter("window-paced"));
        const writer = yield* writing(gate, order);
        const job = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* gate.enter("window-paced");
            yield* first.leave;
            yield* settled;
            yield* Effect.scoped(gate.enter("window-paced"));
            order.push("job");
          }),
        ).pipe(Effect.forkChild(started));
        yield* TestClock.adjust("1 millis");
        yield* TestClock.adjust(WINDOW_PACED_HOLD);
        yield* Fiber.join(job);
        yield* Fiber.join(writer);
        expect(order).toEqual(["job", "apply"]);
      }),
  );
});
