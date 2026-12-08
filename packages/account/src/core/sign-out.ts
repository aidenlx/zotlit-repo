import { Data, Option } from "effect";

import type { Machine } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

import type { Mark } from "./tokens.ts";

export type SignOutState = Data.TaggedEnum<{
  None: object;
  Queued: object;
  Done: object;
}>;
export const SignOutState = Data.taggedEnum<SignOutState>();

export type SignOutEvent = Data.TaggedEnum<{
  SignOutRequested: { readonly mark: Mark };
  RevocationsRestored: object;
  RevocationSettled: object;
}>;
export const SignOutEvent = Data.taggedEnum<SignOutEvent>();

export const queuesToken = (mark: Mark) => mark._tag === "Settled";

export function transition(
  state: SignOutState,
  event: SignOutEvent,
): Option.Option<SignOutState> {
  switch (event._tag) {
    case "SignOutRequested":
      return Option.some(
        queuesToken(event.mark) || state._tag === "Queued"
          ? SignOutState.Queued()
          : SignOutState.None(),
      );
    case "RevocationsRestored":
      return state._tag === "None"
        ? Option.some(SignOutState.Queued())
        : Option.none();
    case "RevocationSettled":
      return state._tag === "Queued"
        ? Option.some(SignOutState.Done())
        : Option.none();
  }
}

export const SignOutMachine: Machine<SignOutState, SignOutEvent> = {
  name: "SignOut.vault",
  initial: SignOutState.None(),
  transition,
};
