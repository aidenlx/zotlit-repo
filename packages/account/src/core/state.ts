import { Data, Option, Schema } from "effect";

import type { Me } from "@zotlit/cloud-contract";

import type { CloudConfig } from "./cloud.ts";

export type RevocationNotice = "revoked" | "revoke-retry";

export type SettledNotice = RevocationNotice | "none";

export type SignedOutNotice =
  | "none"
  | "cancelled"
  | "failed"
  | "ended"
  | "code-expired"
  | RevocationNotice;

export type ReadFailure = "connection" | "other";

export interface SignInCode {
  readonly userCode: string;
  readonly verificationUri: string;
}

export interface SignInAttempt {
  readonly id: string;
  readonly config: CloudConfig;
  readonly code?: SignInCode;
}

export type AccountRead = Data.TaggedEnum<{
  Loading: object;
  Unread: { readonly failure: ReadFailure };
  Read: { readonly me: Me; readonly failure: ReadFailure | "none" };
}>;
export const AccountRead = Data.taggedEnum<AccountRead>();

export type AccountState = Data.TaggedEnum<{
  SignedOut: {
    readonly notice: SignedOutNotice;
    readonly revocation?: number;
  };
  SigningIn: { readonly attempt: SignInAttempt };
  SignedIn: { readonly account: AccountRead };
}>;
export const AccountState = Data.taggedEnum<AccountState>();

export type AccountEvent = Data.TaggedEnum<{
  SignInStarted: { readonly attempt: SignInAttempt };
  SignInCancelled: object;
  CodeIssued: { readonly attempt: string; readonly code: SignInCode };
  AttemptEnded: {
    readonly attempt: string;
    readonly notice: "cancelled" | "failed" | "code-expired";
  };
  AttemptSucceeded: { readonly attempt: string };
  AccountLoaded: { readonly me: Me };
  AccountLoadFailed: { readonly failure: ReadFailure };
  SessionRestored: object;
  SessionEnded: object;
  SignOutRequested: {
    readonly notice: SignedOutNotice;
    readonly revocation?: number;
  };
  RevocationQueued: { readonly revocation: number };
  RevocationSettled: {
    readonly notice: SettledNotice;
    readonly revocation: number;
  };
}>;
export const AccountEvent = Data.taggedEnum<AccountEvent>();

const waitsFor = (state: AccountState, attempt: string) =>
  state._tag === "SigningIn" && state.attempt.id === attempt;

const waitsForRevocation = (state: AccountState, revocation: number) =>
  state._tag === "SignedOut" &&
  (state.notice === "none" || state.notice === "revoke-retry") &&
  state.revocation === revocation;

export function transition(
  state: AccountState,
  event: AccountEvent,
): Option.Option<AccountState> {
  switch (event._tag) {
    case "SignInStarted":
      return state._tag === "SignedOut"
        ? Option.some(AccountState.SigningIn({ attempt: event.attempt }))
        : Option.none();
    case "SignInCancelled":
      return state._tag === "SigningIn"
        ? Option.some(AccountState.SignedOut({ notice: "none" }))
        : Option.none();
    case "CodeIssued":
      return state._tag === "SigningIn" && state.attempt.id === event.attempt
        ? Option.some(
            AccountState.SigningIn({
              attempt: { ...state.attempt, code: event.code },
            }),
          )
        : Option.none();
    case "AttemptEnded":
      return waitsFor(state, event.attempt)
        ? Option.some(AccountState.SignedOut({ notice: event.notice }))
        : Option.none();
    case "AttemptSucceeded":
      return waitsFor(state, event.attempt)
        ? Option.some(AccountState.SignedIn({ account: AccountRead.Loading() }))
        : Option.none();
    case "AccountLoaded":
      return state._tag === "SignedIn"
        ? Option.some(
            AccountState.SignedIn({
              account: AccountRead.Read({ me: event.me, failure: "none" }),
            }),
          )
        : Option.none();
    case "AccountLoadFailed":
      return state._tag === "SignedIn"
        ? Option.some(
            AccountState.SignedIn({
              account:
                state.account._tag === "Read"
                  ? AccountRead.Read({
                      me: state.account.me,
                      failure: event.failure,
                    })
                  : AccountRead.Unread({ failure: event.failure }),
            }),
          )
        : Option.none();
    case "SessionRestored":
      return state._tag === "SignedOut"
        ? Option.some(AccountState.SignedIn({ account: AccountRead.Loading() }))
        : Option.none();
    case "SessionEnded":
      return state._tag === "SignedIn"
        ? Option.some(AccountState.SignedOut({ notice: "ended" }))
        : Option.none();
    case "SignOutRequested":
      return state._tag === "SignedIn"
        ? Option.some(
            AccountState.SignedOut({
              notice: event.notice,
              ...(event.revocation === undefined
                ? {}
                : { revocation: event.revocation }),
            }),
          )
        : Option.none();
    case "RevocationQueued":
      return state._tag === "SignedOut" && state.notice === "none"
        ? Option.some(
            AccountState.SignedOut({
              notice: "revoke-retry",
              revocation: event.revocation,
            }),
          )
        : Option.none();
    case "RevocationSettled":
      return waitsForRevocation(state, event.revocation)
        ? Option.some(
            AccountState.SignedOut({
              notice: event.notice,
              ...(event.notice === "revoke-retry"
                ? { revocation: event.revocation }
                : {}),
            }),
          )
        : Option.none();
  }
}

export type CallbackFailure =
  | "unknown-state"
  | "used"
  | "other-vault"
  | "expired"
  | "issuer"
  | "refused"
  | "exchange"
  | "store";

export type CallbackOutcome = Data.TaggedEnum<{
  SignedIn: object;
  Cancelled: object;
  Withdrawn: object;
  Failed: { readonly reason: CallbackFailure };
}>;
export const CallbackOutcome = Data.taggedEnum<CallbackOutcome>();

export interface CallbackParams {
  readonly state?: string | undefined;
  readonly code?: string | undefined;
  readonly error?: string | undefined;
  readonly iss?: string | undefined;
}

export const TokenFailure = Schema.Literals([
  "transport",
  "refused",
  "status",
  "malformed",
  "insecure",
]);
export type TokenFailure = typeof TokenFailure.Type;

export class AccountSignedOut extends Schema.TaggedError<
  AccountSignedOut,
  { readonly brand: unique symbol }
>()("AccountSignedOut", {}) {}

export class AccountRefreshUnsettled extends Schema.TaggedError<
  AccountRefreshUnsettled,
  { readonly brand: unique symbol }
>()("AccountRefreshUnsettled", { reason: TokenFailure }) {}
