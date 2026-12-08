import { Array as Arr, Option } from "effect";

import type { Machine, Tagged } from "./machine.ts";
import { Refused } from "./machine.ts";

export const replay = <S extends Tagged, E extends Tagged>(
  machine: Machine<S, E>,
  events: Iterable<E>,
  from: S = machine.initial,
): ReadonlyArray<S> =>
  Arr.scan(Array.from(events), from, (state, event) => {
    const next = machine.transition(state, event);
    if (Option.isNone(next)) throw Refused.make({ state, event });
    return next.value;
  });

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
  values: Readonly<Record<string, string>>,
  variable: string,
  { map, what }: { map: Readonly<Record<string, string>>; what: string },
) => {
  const value = values[variable];
  if (value === undefined)
    throw new Error(`The trace step has no value of ${variable}`);
  const name = map[value];
  if (name === undefined)
    throw new Error(`The name map has no ${what} for ${variable} = ${value}`);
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
      state: nameOf(values, names.variable, {
        map: names.states,
        what: "state",
      }),
      message: Option.fromUndefinedOr(names.messages).pipe(
        Option.map(({ variable, keys }) =>
          nameOf(values, variable, { map: keys, what: "message key" }),
        ),
      ),
    };
  });
