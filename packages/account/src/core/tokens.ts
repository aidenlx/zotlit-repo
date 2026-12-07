import type { Redacted } from "effect";
import { Data, Option } from "effect";

import type { Machine } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

import type { CloudConfig } from "./cloud.ts";

export interface Access {
  readonly token: Redacted.Redacted;
  readonly expiresAt: number;
}

export type Mark = "none" | "unsettled";

export type Read = "me" | "me2";

export type TokensState = Data.TaggedEnum<{
  None: object;
  Valid: {
    readonly config: CloudConfig;
    readonly access: Access;
    readonly read: Read;
  };
  Expired: {
    readonly config: CloudConfig;
    readonly pc: "idle" | "refresh";
    readonly mark: Mark;
    readonly read: Read;
  };
}>;
export const TokensState = Data.taggedEnum<TokensState>();

export type TokensEvent = Data.TaggedEnum<{
  SessionRestored: { readonly config: CloudConfig };
  AttemptSucceeded: { readonly config: CloudConfig; readonly access: Access };
  AccessTokenAExpires: object;
  RefreshSent: object;
  TokenAnswered: { readonly access: Access };
  RefreshRefused: object;
  NoAnswer: object;
  MeAnswered: object;
  MeUnauthorized: object;
  SessionEndedByServer: object;
  SignOutRequested: object;
}>;
export const TokensEvent = Data.taggedEnum<TokensEvent>();

const expired = (
  config: CloudConfig,
  fields: {
    readonly pc: "idle" | "refresh";
    readonly mark: Mark;
    readonly read: Read;
  },
) => TokensState.Expired({ config, ...fields });

export function transition(
  state: TokensState,
  event: TokensEvent,
): Option.Option<TokensState> {
  switch (event._tag) {
    case "SessionRestored":
      return state._tag === "None"
        ? Option.some(
            expired(event.config, { pc: "idle", mark: "none", read: "me" }),
          )
        : Option.none();
    case "AttemptSucceeded":
      return state._tag === "None"
        ? Option.some(
            TokensState.Valid({
              config: event.config,
              access: event.access,
              read: "me",
            }),
          )
        : Option.none();
    case "AccessTokenAExpires":
      return state._tag === "Valid"
        ? Option.some(
            expired(state.config, {
              pc: "idle",
              mark: "none",
              read: state.read,
            }),
          )
        : Option.none();
    case "RefreshSent":
      return state._tag === "Expired" && state.pc === "idle"
        ? Option.some(
            expired(state.config, {
              pc: "refresh",
              mark: state.mark,
              read: state.read,
            }),
          )
        : Option.none();
    case "TokenAnswered":
      return state._tag === "Expired" && state.pc === "refresh"
        ? Option.some(
            TokensState.Valid({
              config: state.config,
              access: event.access,
              read: state.read,
            }),
          )
        : Option.none();
    case "RefreshRefused":
      return state._tag === "Expired" && state.pc === "refresh"
        ? Option.some(
            expired(state.config, { pc: "idle", mark: state.mark, read: "me" }),
          )
        : Option.none();
    case "NoAnswer":
      return state._tag === "Expired" && state.pc === "refresh"
        ? Option.some(
            expired(state.config, {
              pc: "idle",
              mark: "unsettled",
              read: "me",
            }),
          )
        : Option.none();
    case "MeAnswered":
      if (state._tag === "None") return Option.none();
      return Option.some(
        state._tag === "Valid"
          ? TokensState.Valid({ ...state, read: "me" })
          : TokensState.Expired({ ...state, read: "me" }),
      );
    case "MeUnauthorized":
      if (state._tag !== "Valid") return Option.none();
      return state.read === "me"
        ? Option.some(
            expired(state.config, { pc: "refresh", mark: "none", read: "me2" }),
          )
        : Option.some(TokensState.None());
    case "SessionEndedByServer":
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
