import { Data, Option } from "effect";

import type { Machine } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

export interface PageOwner {
  readonly flow: "sign-in" | "sign-out" | "code";
  readonly state: string;
}

export type SheetState = Data.TaggedEnum<{
  Closed: object;
  Open: PageOwner;
}>;
export const SheetState = Data.taggedEnum<SheetState>();

export type SheetEvent = Data.TaggedEnum<{
  PageOpened: PageOwner;
  PageClosed: PageOwner;
  AndroidBack: object;
}>;
export const SheetEvent = Data.taggedEnum<SheetEvent>();

export function transition(
  state: SheetState,
  event: SheetEvent,
): Option.Option<SheetState> {
  switch (event._tag) {
    case "PageOpened":
      return Option.some(
        SheetState.Open({ flow: event.flow, state: event.state }),
      );
    case "PageClosed":
      return state._tag === "Open" &&
        state.flow === event.flow &&
        state.state === event.state
        ? Option.some(SheetState.Closed())
        : Option.none();
    case "AndroidBack":
      return state._tag === "Open"
        ? Option.some(SheetState.Closed())
        : Option.none();
  }
}

export const SheetMachine: Machine<SheetState, SheetEvent> = {
  name: "SignOut.sheet",
  initial: SheetState.Closed(),
  transition,
};
