import type { Scope } from "effect";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Latch,
  Semaphore,
} from "effect";

import { monotonicMillis } from "@zotlit/plugin-kernel/worker/effect-clock.ts";

/**
 * Who sets the pace of a reader. A `worker-paced` one reads to its end with no
 * wait for the window. A `window-paced` one, a Snapshot or a stream, can wait
 * for the window, and the window can need one more borrow before it lets go. A
 * `revocable` one is worker-paced and also leaves when it is revoked.
 */
export type ReaderKind = "worker-paced" | "window-paced" | "revocable";

/** A `request` is an `ItemQuery` or a `QueryAnswer` from its message to its answer. It can wait for a query slot before it reads. */
export type Presence = ReaderKind | "request";

/**
 * What a writer does next, when it waits for those that were in when it asked.
 * They finish first, with the gate open: a started search borrows again inside
 * its borrow, and a closed gate would stop both. A build step then runs beside
 * a later reader, and beside each window-paced one, because a batch of notes
 * keeps one Snapshot until it ends. An exclusive step needs an empty replica: it
 * closes the gate, but not on a later window-paced reader, which can stay long.
 * It holds back new readers of that kind only, so that they cannot follow each
 * other without end.
 */
export function nextTurn(
  present: ReadonlyMap<number, Presence>,
  presentAtAsk: ReadonlySet<number>,
): "wait" | "run" | "close-gate" | "hold-window-paced" {
  if ([...presentAtAsk].some((token) => present.has(token))) return "wait";
  const kinds = new Set(present.values());
  if (kinds.has("window-paced")) return "hold-window-paced";
  return kinds.has("worker-paced") || kinds.has("revocable")
    ? "close-gate"
    : "run";
}

/**
 * How long a writer holds back new window-paced readers. It ends the hold,
 * because one that waits here can be the borrow that a job of the window needs
 * before it lets go of its Snapshot.
 */
export const WINDOW_PACED_HOLD = Duration.seconds(1);

export interface ReadGate {
  readonly enter: (
    kind: Exclude<ReaderKind, "revocable">,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly enterRevocable: Effect.Effect<
    Deferred.Deferred<void>,
    never,
    Scope.Scope
  >;
  /** Counts a search from the task of its message. Only a build step waits for it: the search itself can wait for an exclusive step. */
  readonly countRequest: Effect.Effect<void, never, Scope.Scope>;
  /** Waits until a build step can run. */
  readonly buildTurn: Effect.Effect<void>;
  readonly exclusive: <A, E>(
    run: Effect.Effect<A, E>,
    onBlocked?: () => void,
  ) => Effect.Effect<A, E>;
  readonly exclusiveTimed: <A, E>(
    run: (closed: ClosedGate) => Effect.Effect<A, E>,
    onBlocked?: () => void,
  ) => Effect.Effect<A, E>;
  readonly waiting: () => boolean;
}

export interface ClosedGate {
  readonly millis: () => number;
  /** Opens the gate for `during`. After it, also when it fails or stops, the gate is closed again and no reader is in. */
  readonly letReadersIn: <A, E>(
    during: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E>;
}

interface Ask {
  readonly presentAtAsk: ReadonlySet<number>;
  readonly left: Deferred.Deferred<void>;
}

export const makeReadGate = Effect.gen(function* () {
  const open = yield* Latch.make(true);
  const openToWindowPaced = yield* Latch.make(true);
  const writers = yield* Semaphore.make(1);
  const present = new Map<number, Presence>();
  const revokes = new Map<number, Deferred.Deferred<void>>();
  const asks = new Set<Ask>();
  const clock = yield* Clock.Clock;
  const elapsed = monotonicMillis(clock);
  let next = 0;
  let waiting = false;

  const settle = (ask: Ask) => {
    if (nextTurn(present, ask.presentAtAsk) !== "wait")
      Deferred.doneUnsafe(ask.left, Exit.void);
  };

  const askFor = (counted: (presence: Presence) => boolean) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const ask: Ask = {
          presentAtAsk: new Set(
            [...present].flatMap(([token, presence]) =>
              counted(presence) ? [token] : [],
            ),
          ),
          left: Deferred.makeUnsafe<void>(),
        };
        asks.add(ask);
        settle(ask);
        return ask;
      }),
      (ask) => Deferred.await(ask.left),
      (ask) => Effect.sync(() => asks.delete(ask)),
    );
  const readersLeave = askFor((presence) => presence !== "request");

  const join = (presence: Presence, revoke?: Deferred.Deferred<void>) =>
    Effect.suspend(() => {
      const token = next++;
      present.set(token, presence);
      if (revoke) revokes.set(token, revoke);
      return Effect.addFinalizer(() =>
        Effect.sync(() => {
          present.delete(token);
          revokes.delete(token);
          for (const ask of asks) settle(ask);
        }),
      );
    });

  const admit = (kind: ReaderKind, revoke?: Deferred.Deferred<void>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const latches =
          kind === "window-paced" ? [open, openToWindowPaced] : [open];
        for (;;) {
          const closed = latches.find((latch) => !Latch.isOpen(latch));
          if (closed === undefined) return yield* join(kind, revoke);
          yield* restore(closed.await);
        }
      }),
    );

  const exclusiveTimed = <A, E>(
    run: (closed: ClosedGate) => Effect.Effect<A, E>,
    onBlocked?: () => void,
  ): Effect.Effect<A, E> =>
    Effect.suspend(() => {
      let closedAt = 0;
      let closedBefore = 0;
      const close = Effect.gen(function* () {
        const verdict = () => nextTurn(present, new Set());
        waiting = true;
        for (;;) {
          yield* openToWindowPaced.open;
          if (verdict() === "hold-window-paced") onBlocked?.();
          yield* readersLeave;
          if (verdict() !== "hold-window-paced") break;
          yield* openToWindowPaced.close;
          yield* Effect.timeoutOption(
            Effect.interruptible(
              askFor((presence) => presence === "window-paced"),
            ),
            WINDOW_PACED_HOLD,
          );
          if (verdict() !== "hold-window-paced") break;
        }
        // No yield since the verdict, so that no window-paced reader enters before this.
        Latch.closeUnsafe(open);
        closedAt = elapsed();
        for (const revoke of revokes.values())
          Deferred.doneUnsafe(revoke, Exit.void);
        yield* readersLeave;
        waiting = false;
      });
      const closed: ClosedGate = {
        millis: () => closedBefore + elapsed() - closedAt,
        letReadersIn: (during) =>
          Effect.gen(function* () {
            closedBefore += elapsed() - closedAt;
            yield* openToWindowPaced.open;
            yield* open.open;
            const exit = yield* Effect.exit(during);
            yield* close;
            return yield* exit;
          }),
      };
      return Effect.uninterruptibleMask((restore) =>
        Effect.andThen(
          restore(close),
          Effect.suspend(() => run(closed)),
        ).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              waiting = false;
              yield* openToWindowPaced.open;
              yield* open.open;
            }),
          ),
        ),
      );
    }).pipe(writers.withPermits(1));

  const gate: ReadGate = {
    enter: admit,
    enterRevocable: Effect.suspend(() => {
      const revoke = Deferred.makeUnsafe<void>();
      return Effect.as(admit("revocable", revoke), revoke);
    }),
    countRequest: Effect.uninterruptible(join("request")),
    buildTurn: Effect.gen(function* () {
      // One yield to the host: a message that came during the last step is still in the queue of the Worker, where no count can see it.
      yield* Effect.yieldNow;
      const counted = (presence: Presence) => presence !== "window-paced";
      if (![...present.values()].some(counted)) return;
      yield* askFor(counted);
      // The last reader wakes this fiber before its answer goes out.
      yield* Effect.yieldNow;
    }),
    exclusive: (run, onBlocked) => exclusiveTimed(() => run, onBlocked),
    exclusiveTimed,
    waiting: () => waiting,
  };
  return gate;
});
