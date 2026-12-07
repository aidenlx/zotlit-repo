import { Data, Option } from "effect";

import type { Machine } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

export type AttemptEnd = "used" | "expired";

export type EndedState = Data.TaggedEnum<{
  Unknown: object;
  Known: { readonly ended: ReadonlyMap<string, AttemptEnd> };
}>;
export const EndedState = Data.taggedEnum<EndedState>();

export type EndedEvent = Data.TaggedEnum<{
  ACallback: { readonly attempt: string; readonly end: AttemptEnd };
}>;
export const EndedEvent = Data.taggedEnum<EndedEvent>();

export function transition(
  state: EndedState,
  event: EndedEvent,
): Option.Option<EndedState> {
  const known =
    state._tag === "Known" ? state.ended : new Map<string, AttemptEnd>();
  return Option.some(
    EndedState.Known({
      ended: new Map(known).set(event.attempt, event.end),
    }),
  );
}

export const endOf = (
  state: EndedState,
  attempt: string,
): Option.Option<AttemptEnd> =>
  state._tag === "Known"
    ? Option.fromUndefinedOr(state.ended.get(attempt))
    : Option.none();

export const EndedMachine: Machine<EndedState, EndedEvent> = {
  name: "Authorize.endedKnown",
  initial: EndedState.Unknown(),
  transition,
};
