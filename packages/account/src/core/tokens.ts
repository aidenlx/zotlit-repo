import type { Redacted } from "effect";
import { Data, Option } from "effect";

import type { Machine } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

import type { CloudConfig } from "./cloud.ts";

export interface Access {
  readonly token: Redacted.Redacted;
  readonly expiresAt: number;
}

export const RESEND_WINDOW_MS = 6 * 1000;

export type Mark = Data.TaggedEnum<{
  Settled: object;
  Unsettled: {
    readonly firstSentAt: number;
    readonly window: "inside" | "passed";
  };
}>;
export const Mark = Data.taggedEnum<Mark>();

export type MeRead = "me" | "me2";

export type TokensState = Data.TaggedEnum<{
  None: object;
  Valid: {
    readonly config: CloudConfig;
    readonly access: Access;
    readonly meRead: MeRead;
  };
  Expired: {
    readonly config: CloudConfig;
    readonly renewal: "idle" | "refresh";
    readonly mark: Mark;
    readonly meRead: MeRead;
  };
}>;
export const TokensState = Data.taggedEnum<TokensState>();

export type TokensEvent = Data.TaggedEnum<{
  SessionRestored: { readonly config: CloudConfig; readonly mark: Mark };
  AttemptSucceeded: { readonly config: CloudConfig; readonly access: Access };
  AccessTokenAExpires: object;
  RefreshSent: object;
  TokenAnswered: { readonly access: Access };
  RefreshRefused: object;
  NoAnswer: { readonly sentAt: number };
  HalfWindowPasses: object;
  MeAnswered: object;
  MeUnauthorized: object;
  SessionEndedByServer: object;
  SignOutRequested: object;
}>;
export const TokensEvent = Data.taggedEnum<TokensEvent>();

const expired = (
  config: CloudConfig,
  fields: {
    readonly renewal: "idle" | "refresh";
    readonly mark: Mark;
    readonly meRead: MeRead;
  },
) => TokensState.Expired({ config, ...fields });

const afterLoss = (
  config: CloudConfig,
  mark: Mark,
): Option.Option<TokensState> =>
  Option.some(
    mark._tag === "Unsettled" && mark.window === "passed"
      ? TokensState.None()
      : expired(config, { renewal: "idle", mark, meRead: "me" }),
  );

export function transition(
  state: TokensState,
  event: TokensEvent,
): Option.Option<TokensState> {
  switch (event._tag) {
    case "SessionRestored":
      return state._tag === "None"
        ? Option.some(
            expired(event.config, {
              renewal: "idle",
              mark: event.mark,
              meRead: "me",
            }),
          )
        : Option.none();
    case "AttemptSucceeded":
      return state._tag === "None"
        ? Option.some(
            TokensState.Valid({
              config: event.config,
              access: event.access,
              meRead: "me",
            }),
          )
        : Option.none();
    case "AccessTokenAExpires":
      return state._tag === "Valid"
        ? Option.some(
            expired(state.config, {
              renewal: "idle",
              mark: Mark.Settled(),
              meRead: state.meRead,
            }),
          )
        : Option.none();
    case "RefreshSent":
      return state._tag === "Expired" && state.renewal === "idle"
        ? Option.some(
            expired(state.config, {
              renewal: "refresh",
              mark: state.mark,
              meRead: state.meRead,
            }),
          )
        : Option.none();
    case "TokenAnswered":
      return state._tag === "Expired" && state.renewal === "refresh"
        ? Option.some(
            TokensState.Valid({
              config: state.config,
              access: event.access,
              meRead: state.meRead,
            }),
          )
        : Option.none();
    case "RefreshRefused":
      return state._tag === "Expired" && state.renewal === "refresh"
        ? afterLoss(state.config, state.mark)
        : Option.none();
    case "NoAnswer":
      if (state._tag !== "Expired" || state.renewal !== "refresh")
        return Option.none();
      return afterLoss(
        state.config,
        state.mark._tag === "Settled"
          ? Mark.Unsettled({ firstSentAt: event.sentAt, window: "inside" })
          : state.mark,
      );
    case "HalfWindowPasses":
      if (
        state._tag !== "Expired" ||
        state.mark._tag !== "Unsettled" ||
        state.mark.window !== "inside"
      )
        return Option.none();
      return Option.some(
        state.renewal === "idle"
          ? TokensState.None()
          : expired(state.config, {
              renewal: state.renewal,
              mark: Mark.Unsettled({ ...state.mark, window: "passed" }),
              meRead: state.meRead,
            }),
      );
    case "MeAnswered":
      if (state._tag === "None") return Option.none();
      return Option.some(
        state._tag === "Valid"
          ? TokensState.Valid({ ...state, meRead: "me" })
          : TokensState.Expired({ ...state, meRead: "me" }),
      );
    case "MeUnauthorized":
      if (state._tag !== "Valid") return Option.none();
      return state.meRead === "me"
        ? Option.some(
            expired(state.config, {
              renewal: "refresh",
              mark: Mark.Settled(),
              meRead: "me2",
            }),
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

export const markOf = (state: TokensState): Mark =>
  state._tag === "Expired" ? state.mark : Mark.Settled();

export const TokensMachine: Machine<TokensState, TokensEvent> = {
  name: "Tokens.session",
  initial: TokensState.None(),
  transition,
};
