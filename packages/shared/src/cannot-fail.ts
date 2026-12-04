import { Effect } from "effect";

export function cannotFail(
  reason: string,
): <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, never, R>;
export function cannotFail(
  reason: string,
  failure: unknown,
): Effect.Effect<never>;
export function cannotFail(reason: string, ...failure: [] | [unknown]) {
  if (failure.length > 0)
    return Effect.die(new Error(reason, { cause: failure[0] }));
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catch((cause) => Effect.die(new Error(reason, { cause }))),
    );
}
