import type { Redacted } from "effect";
import { Data, Option } from "effect";

import type { Machine } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

import type { CloudConfig } from "./cloud.ts";

export interface Access {
  readonly token: Redacted.Redacted;
  readonly expiresAt: number;
}

export type Mark = "none" | "unsettled";

export type TokensState = Data.TaggedEnum<{
  None: object;
  Valid: { readonly config: CloudConfig; readonly access: Access };
  Expired: {
    readonly config: CloudConfig;
    readonly pc: "idle" | "refresh";
    readonly mark: Mark;
  };
}>;
export const TokensState = Data.taggedEnum<TokensState>();

export type TokensEvent = Data.TaggedEnum<{
  SessionRestored: { readonly config: CloudConfig };
  AttemptSucceeded: { readonly config: CloudConfig; readonly access: Access };
  AccessTokenAExpires: object;
  RefreshSent: object;
  TokenAnswered: { readonly access: Access };
  NoAnswer: object;
  SessionEnded: object;
  SignOutRequested: object;
}>;
export const TokensEvent = Data.taggedEnum<TokensEvent>();

const expired = (config: CloudConfig, pc: "idle" | "refresh", mark: Mark) =>
  TokensState.Expired({ config, pc, mark });

export function transition(
  state: TokensState,
  event: TokensEvent,
): Option.Option<TokensState> {
  switch (event._tag) {
    case "SessionRestored":
      return state._tag === "None"
        ? Option.some(expired(event.config, "idle", "none"))
        : Option.none();
    case "AttemptSucceeded":
      return state._tag === "None"
        ? Option.some(
            TokensState.Valid({ config: event.config, access: event.access }),
          )
        : Option.none();
    case "AccessTokenAExpires":
      return state._tag === "Valid"
        ? Option.some(expired(state.config, "idle", "none"))
        : Option.none();
    case "RefreshSent":
      return state._tag === "Expired" && state.pc === "idle"
        ? Option.some(expired(state.config, "refresh", state.mark))
        : Option.none();
    case "TokenAnswered":
      return state._tag === "Expired" && state.pc === "refresh"
        ? Option.some(
            TokensState.Valid({ config: state.config, access: event.access }),
          )
        : Option.none();
    case "NoAnswer":
      return state._tag === "Expired" && state.pc === "refresh"
        ? Option.some(expired(state.config, "idle", "unsettled"))
        : Option.none();
    case "SessionEnded":
      return state._tag === "Expired"
        ? Option.some(TokensState.None())
        : Option.none();
    case "SignOutRequested":
      return state._tag === "None"
        ? Option.none()
        : Option.some(TokensState.None());
  }
}

export const TokensMachine: Machine<TokensState, TokensEvent> = {
  name: "Tokens.session",
  initial: TokensState.None(),
  transition,
};
