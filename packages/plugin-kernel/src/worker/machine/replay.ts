import { Option } from "effect";

import type { Machine, Tagged } from "./machine.ts";
import { Refused } from "./machine.ts";

export const replay = <S extends Tagged, E extends Tagged>(
  machine: Machine<S, E>,
  events: Iterable<E>,
  from: S = machine.initial,
): ReadonlyArray<S> =>
  Array.from(events).reduce<ReadonlyArray<S>>(
    (states, event) => {
      const state = states.at(-1) ?? from;
      const next = machine.transition(state, event);
      if (Option.isNone(next)) throw Refused.make({ state, event });
      return [...states, next.value];
    },
    [from],
  );

export interface TraceStep {
  readonly action: string;
  readonly values: Readonly<Record<string, string>>;
}

export interface TraceNames<E> {
  readonly variable: string;
  readonly events: Readonly<
    Record<string, (values: Readonly<Record<string, string>>) => E>
  >;
  readonly states: Readonly<Record<string, string>>;
  readonly messages?: {
    readonly variable: string;
    readonly keys: Readonly<Record<string, string>>;
  };
}

export interface ReplayStep<E> {
  readonly action: string;
  readonly event: E;
  readonly state: string;
  readonly message: Option.Option<string>;
}

const nameOf = (
  map: Readonly<Record<string, string>>,
  value: string | undefined,
  what: string,
) => {
  const name = value === undefined ? undefined : map[value];
  if (name === undefined)
    throw new Error(`The name map has no ${what} for ${value}`);
  return name;
};

export const fromTrace = <E>(
  trace: ReadonlyArray<TraceStep>,
  names: TraceNames<E>,
): ReadonlyArray<ReplayStep<E>> =>
  trace.map(({ action, values }) => {
    const eventOf = names.events[action];
    if (eventOf === undefined)
      throw new Error(`The name map has no event for ${action}`);
    return {
      action,
      event: eventOf(values),
      state: nameOf(names.states, values[names.variable], "state"),
      message: Option.fromUndefinedOr(names.messages).pipe(
        Option.map(({ variable, keys }) =>
          nameOf(keys, values[variable], "message key"),
        ),
      ),
    };
  });
