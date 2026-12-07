import type { Stream } from "effect";
import {
  Effect,
  Option,
  Predicate,
  Result,
  Schema,
  SubscriptionRef,
} from "effect";

export interface Tagged {
  readonly _tag: string;
}

export interface Machine<S extends Tagged, E extends Tagged> {
  readonly name: string;
  readonly initial: S;
  readonly transition: (state: S, event: E) => Option.Option<S>;
}

const TaggedValue = Schema.declare(
  (input: unknown): input is Tagged =>
    Predicate.hasProperty(input, "_tag") && typeof input._tag === "string",
);

export class Refused extends Schema.TaggedError<
  Refused,
  { readonly brand: unique symbol }
>()("Refused", {
  state: TaggedValue,
  event: TaggedValue,
}) {}

export interface Runner<S extends Tagged, E extends Tagged> {
  readonly state: Effect.Effect<S>;
  readonly changes: Stream.Stream<S>;
  readonly send: (event: E) => Effect.Effect<S, Refused>;
}

export const run = <S extends Tagged, E extends Tagged>(
  machine: Machine<S, E>,
): Effect.Effect<Runner<S, E>> =>
  Effect.map(SubscriptionRef.make(machine.initial), (ref): Runner<S, E> => ({
    state: SubscriptionRef.get(ref),
    changes: SubscriptionRef.changes(ref),
    send: (event) =>
      SubscriptionRef.modifySome(
        ref,
        (state): readonly [Result.Result<S, Refused>, Option.Option<S>] =>
          Option.match(machine.transition(state, event), {
            onNone: () => [
              Result.fail(Refused.make({ state, event })),
              Option.none(),
            ],
            onSome: (next) => [Result.succeed(next), Option.some(next)],
          }),
      ).pipe(
        Effect.flatMap((answer) => Effect.fromResult(answer)),
        Effect.tapError((refused) =>
          Effect.logDebug("Refused an event").pipe(
            Effect.annotateLogs({
              machine: machine.name,
              state: refused.state._tag,
              event: refused.event._tag,
            }),
          ),
        ),
      ),
  }));
