import type { Scope } from "effect";
import { Clock, Deferred, Effect, Exit, Latch, Semaphore } from "effect";

import { monotonicMillis } from "@zotlit/plugin-kernel/worker/effect-clock.ts";

/**
 * How a reader leaves: a `held` one can wait for the window first, a `brief`
 * one never does, and a `yielding` one also leaves when it is revoked.
 */
export type ReaderKind = "held" | "brief" | "yielding";

/**
 * Who runs next, for a writer that asked while the readers `asked` were in.
 * These finish first, with the gate open: a started search borrows again inside
 * its borrow, and a closed gate would stop both. A build step does not wait for
 * a later reader. An exclusive step closes the gate and waits for it, but asks
 * again while one is `held`: that one can stay long, and a closed gate would
 * stop all other reads.
 */
export function nextTurn(
  present: ReadonlyMap<number, ReaderKind>,
  asked: ReadonlySet<number>,
): "readers" | "writer" | "close" | "ask-again" {
  if ([...asked].some((token) => present.has(token))) return "readers";
  if (present.size === 0) return "writer";
  return [...present.values()].includes("held") ? "ask-again" : "close";
}

/**
 * The yields of a build step before it asks, so that a request whose message
 * has come can reach the gate first. Measured at 100,000 papers on the SQLite
 * Engine, in a Worker of headless Chromium with the in-process RPC client: 20
 * of 420 suggester searches met a second build step with 4 yields, and none of
 * 411 with 5. The number depends on the host, on the path from the message to
 * the gate, and on the scheduler of Effect. Measure again when one changes.
 */
const ARRIVAL_YIELDS = 5;

export interface ReadGate {
  readonly enter: Effect.Effect<void, never, Scope.Scope>;
  readonly enterBrief: Effect.Effect<void, never, Scope.Scope>;
  readonly enterYielding: Effect.Effect<
    Deferred.Deferred<void>,
    never,
    Scope.Scope
  >;
  /** Waits for the turn of a step that can run beside a later reader. */
  readonly turn: Effect.Effect<void>;
  readonly exclusive: <A, E>(
    run: Effect.Effect<A, E>,
    onBlocked?: () => void,
  ) => Effect.Effect<A, E>;
  readonly exclusiveTimed: <A, E>(
    run: (closedMillis: () => number) => Effect.Effect<A, E>,
    onBlocked?: () => void,
  ) => Effect.Effect<A, E>;
  readonly waiting: () => boolean;
}

interface Turn {
  readonly asked: ReadonlySet<number>;
  readonly left: Deferred.Deferred<void>;
  readonly exclusive: boolean;
}

export const makeReadGate = Effect.gen(function* () {
  const open = yield* Latch.make(true);
  const writers = yield* Semaphore.make(1);
  const present = new Map<number, ReaderKind>();
  const revokes = new Map<number, Deferred.Deferred<void>>();
  const turns = new Set<Turn>();
  const clock = yield* Clock.Clock;
  const elapsed = monotonicMillis(clock);
  let next = 0;
  let waiting = false;
  let closedAt = 0;

  const close = () => {
    if (Latch.closeUnsafe(open)) closedAt = elapsed();
  };

  const settle = (turn: Turn) => {
    const verdict = nextTurn(present, turn.asked);
    if (verdict === "readers") return;
    if (turn.exclusive && verdict === "writer") close();
    Deferred.doneUnsafe(turn.left, Exit.void);
  };

  const readersLeft = (exclusive: boolean) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const turn: Turn = {
          asked: new Set(present.keys()),
          left: Deferred.makeUnsafe<void>(),
          exclusive,
        };
        turns.add(turn);
        settle(turn);
        return turn;
      }),
      (turn) => Deferred.await(turn.left),
      (turn) => Effect.sync(() => turns.delete(turn)),
    );

  const admit = (kind: ReaderKind, revoke?: Deferred.Deferred<void>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        while (!Latch.isOpen(open)) yield* restore(open.await);
        const token = next++;
        present.set(token, kind);
        if (revoke) revokes.set(token, revoke);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            present.delete(token);
            revokes.delete(token);
            for (const turn of turns) settle(turn);
          }),
        );
      }),
    );

  const enterYielding = Effect.suspend(() => {
    const revoke = Deferred.makeUnsafe<void>();
    return Effect.as(admit("yielding", revoke), revoke);
  });

  const exclusiveTimed = <A, E>(
    run: (closedMillis: () => number) => Effect.Effect<A, E>,
    onBlocked?: () => void,
  ): Effect.Effect<A, E> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        waiting = true;
        for (;;) {
          if ([...present.values()].includes("held")) onBlocked?.();
          yield* restore(readersLeft(true));
          if (nextTurn(present, new Set()) !== "ask-again") break;
        }
        close();
        for (const revoke of revokes.values())
          Deferred.doneUnsafe(revoke, Exit.void);
        yield* restore(readersLeft(true));
        waiting = false;
        return yield* run(() => elapsed() - closedAt);
      }).pipe(
        Effect.ensuring(
          Effect.andThen(
            Effect.sync(() => {
              waiting = false;
            }),
            open.open,
          ),
        ),
      ),
    ).pipe(writers.withPermits(1));

  const gate: ReadGate = {
    enter: admit("held"),
    enterBrief: admit("brief"),
    enterYielding,
    turn: Effect.gen(function* () {
      for (let turn = 0; turn < ARRIVAL_YIELDS; turn++) yield* Effect.yieldNow;
      yield* readersLeft(false);
    }),
    exclusive: (run, onBlocked) => exclusiveTimed(() => run, onBlocked),
    exclusiveTimed,
    waiting: () => waiting,
  };
  return gate;
});
