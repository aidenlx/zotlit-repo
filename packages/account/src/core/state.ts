import { Data, Option, Schema } from "effect";

import type { Me } from "@zotlit/cloud-contract";
import type { Machine } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

import type { CloudConfig } from "./cloud.ts";
import { Refusal } from "./refusal.ts";

export type SignedOutNotice =
  | "none"
  | "cancelled"
  | "failed"
  | "endedByServer"
  | "connectionLost"
  | "code-expired";

export type Wait = "running" | "ended";

export type Warning = Data.TaggedEnum<{
  None: object;
  Connection: object;
  Other: object;
  UpdateRequired: object;
  TooMany: { readonly retryAt: number; readonly wait: Wait };
  Unavailable: { readonly retryAt: number; readonly wait: Wait };
}>;
export const Warning = Data.taggedEnum<Warning>();

export interface SignInCode {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string;
}

export interface SignInAttempt {
  readonly id: string;
  readonly config: CloudConfig;
  readonly code?: SignInCode;
}

export type AccountRead = Data.TaggedEnum<{
  Loading: { readonly last: Option.Option<Me> };
  Unread: { readonly warning: Warning };
  Read: { readonly me: Me; readonly warning: Warning };
}>;
export const AccountRead = Data.taggedEnum<AccountRead>();

export type AccountState = Data.TaggedEnum<{
  SignedOut: { readonly notice: SignedOutNotice };
  SigningIn: { readonly attempt: SignInAttempt };
  SignedIn: { readonly account: AccountRead };
}>;
export const AccountState = Data.taggedEnum<AccountState>();

export type AccountEvent = Data.TaggedEnum<{
  SignInStarted: { readonly attempt: SignInAttempt };
  SignInCancelled: { readonly attempt: string };
  CodeIssued: { readonly attempt: string; readonly code: SignInCode };
  AttemptEnded: {
    readonly attempt: string;
    readonly notice: "cancelled" | "failed" | "code-expired";
  };
  AttemptSucceeded: { readonly attempt: string };
  AccountLoaded: { readonly me: Me };
  AccountLoadFailed: { readonly warning: Warning };
  YouCheckAgain: object;
  WaitEnded: object;
  SessionRestored: object;
  SessionEndedByServer: object;
  RenewalLost: object;
  SignOutRequested: { readonly notice: SignedOutNotice };
}>;
export const AccountEvent = Data.taggedEnum<AccountEvent>();

const waitsFor = (state: AccountState, attempt: string) =>
  state._tag === "SigningIn" && state.attempt.id === attempt;

const warningOf = (read: AccountRead): Option.Option<Warning> =>
  read._tag === "Loading" ? Option.none() : Option.some(read.warning);

export const lastReadOf = (read: AccountRead): Option.Option<Me> => {
  switch (read._tag) {
    case "Loading":
      return read.last;
    case "Read":
      return Option.some(read.me);
    case "Unread":
      return Option.none();
  }
};

const withWarning = (read: AccountRead, warning: Warning): AccountRead =>
  Option.match(lastReadOf(read), {
    onNone: () => AccountRead.Unread({ warning }),
    onSome: (me) => AccountRead.Read({ me, warning }),
  });

const firstLoading = () => AccountRead.Loading({ last: Option.none() });

export const checksAgain = (warning: Warning) => {
  switch (warning._tag) {
    case "TooMany":
    case "Unavailable":
      return warning.wait === "ended";
    case "UpdateRequired":
      return false;
    default:
      return true;
  }
};

const waitEnded = (warning: Warning): Option.Option<Warning> => {
  switch (warning._tag) {
    case "TooMany":
      return warning.wait === "running"
        ? Option.some(Warning.TooMany({ ...warning, wait: "ended" }))
        : Option.none();
    case "Unavailable":
      return warning.wait === "running"
        ? Option.some(Warning.Unavailable({ ...warning, wait: "ended" }))
        : Option.none();
    default:
      return Option.none();
  }
};

const signedInWith = (read: AccountRead) =>
  AccountState.SignedIn({ account: read });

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
      return waitsFor(state, event.attempt)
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
        ? Option.some(AccountState.SignedIn({ account: firstLoading() }))
        : Option.none();
    case "AccountLoaded":
      return state._tag === "SignedIn"
        ? Option.some(
            AccountState.SignedIn({
              account: AccountRead.Read({
                me: event.me,
                warning: Warning.None(),
              }),
            }),
          )
        : Option.none();
    case "AccountLoadFailed":
      return state._tag === "SignedIn"
        ? Option.some(signedInWith(withWarning(state.account, event.warning)))
        : Option.none();
    case "YouCheckAgain":
      return state._tag === "SignedIn" &&
        Option.exists(warningOf(state.account), (warning) =>
          checksAgain(warning),
        )
        ? Option.some(
            signedInWith(
              AccountRead.Loading({ last: lastReadOf(state.account) }),
            ),
          )
        : Option.none();
    case "WaitEnded":
      return state._tag === "SignedIn"
        ? Option.map(
            Option.flatMap(warningOf(state.account), (warning) =>
              waitEnded(warning),
            ),
            (warning) => signedInWith(withWarning(state.account, warning)),
          )
        : Option.none();
    case "SessionRestored":
      return state._tag === "SignedOut"
        ? Option.some(AccountState.SignedIn({ account: firstLoading() }))
        : Option.none();
    case "SessionEndedByServer":
      return state._tag === "SignedIn"
        ? Option.some(AccountState.SignedOut({ notice: "endedByServer" }))
        : Option.none();
    case "RenewalLost":
      return state._tag === "SignedIn"
        ? Option.some(AccountState.SignedOut({ notice: "connectionLost" }))
        : Option.none();
    case "SignOutRequested":
      return state._tag === "SignedIn"
        ? Option.some(AccountState.SignedOut({ notice: event.notice }))
        : Option.none();
  }
}

export const AccountMachine: Machine<AccountState, AccountEvent> = {
  name: "Account.row",
  initial: AccountState.SignedOut({ notice: "none" }),
  transition,
};

export type CallbackFailure =
  | "unknown-state"
  | "used"
  | "other-vault"
  | "expired"
  | "issuer"
  | "refused"
  | "exchange";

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

export class AccountRefused extends Schema.TaggedError<
  AccountRefused,
  { readonly brand: unique symbol }
>()("AccountRefused", { refusal: Refusal }) {}

export class AccountRefreshUnsettled extends Schema.TaggedError<
  AccountRefreshUnsettled,
  { readonly brand: unique symbol }
>()("AccountRefreshUnsettled", { reason: TokenFailure }) {}
