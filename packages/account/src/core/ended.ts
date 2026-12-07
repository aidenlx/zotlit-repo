import { Data, Option } from "effect";

import type { Machine } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

export type AttemptEnd = "used" | "expired" | "cancelled";

export type EndedState = Data.TaggedEnum<{
  Unknown: object;
  Known: { readonly ended: ReadonlyMap<string, AttemptEnd> };
}>;
export const EndedState = Data.taggedEnum<EndedState>();

export type EndedEvent = Data.TaggedEnum<{
  ACallback: {
    readonly attempt: string;
    readonly end: Exclude<AttemptEnd, "cancelled"> | "withdrawn";
  };
  YouCancel: { readonly attempt: string };
  ObsidianRestarts: { readonly withdrawn: readonly string[] };
}>;
export const EndedEvent = Data.taggedEnum<EndedEvent>();

export function transition(
  state: EndedState,
  event: EndedEvent,
): Option.Option<EndedState> {
  if (event._tag === "ObsidianRestarts")
    return Option.some(
      EndedState.Known({
        ended: new Map(
          event.withdrawn.map((attempt) => [attempt, "cancelled" as const]),
        ),
      }),
    );
  const ended = new Map(
    state._tag === "Known" ? state.ended : new Map<string, AttemptEnd>(),
  );
  if (event._tag === "YouCancel") ended.set(event.attempt, "cancelled");
  else if (event.end === "withdrawn") ended.delete(event.attempt);
  else ended.set(event.attempt, event.end);
  return Option.some(EndedState.Known({ ended }));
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
