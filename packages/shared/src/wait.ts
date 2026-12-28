import { Clock, Duration, Effect, Schedule } from "effect";

import { cannotFail } from "./cannot-fail.ts";

const growing = (
  first: Duration.Input,
  factor: number,
  longest: Duration.Input,
) =>
  Schedule.min([Schedule.exponential(first, factor), Schedule.spaced(longest)]);

export const waits = {
  /** Between two cheap reads of a state that changes by itself. */
  remoteJob: growing("2 seconds", 1.2, "5 seconds"),
  /** Before a repeat of a request that failed, or that starts work on a server. */
  remoteRetry: growing("15 seconds", 2, "5 minutes"),
};
type EndlessWait = (typeof waits)[keyof typeof waits];

export const makeNextGap = (wait: EndlessWait) =>
  Effect.map(Schedule.toStepWithSleep(wait), (sleepNext) =>
    Effect.asVoid(sleepNext(undefined)).pipe(
      cannotFail("each part of the schedule goes on without end"),
    ),
  );

export const sleepUntil = (epochMillis: number) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.sleep(Duration.millis(Math.max(0, epochMillis - now))),
  );

/** Waits, then reads, until a read gives a wanted state or fails. */
export const pollUntil = Effect.fnUntraced(function* <A, E, R>(
  read: Effect.Effect<A, E, R>,
  options: {
    readonly until: (state: A) => boolean;
    readonly wait: EndlessWait;
  },
) {
  const nextGap = yield* makeNextGap(options.wait);
  for (;;) {
    yield* nextGap;
    const state = yield* read;
    if (options.until(state)) return state;
  }
});
