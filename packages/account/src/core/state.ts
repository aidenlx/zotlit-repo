import { Data, Option, Schema } from "effect";

import type { Me } from "@zotlit/cloud-contract";
import type { Machine } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

import type { CloudConfig } from "./cloud.ts";
import { Refusal } from "./refusal.ts";
import type { SignOutState } from "./sign-out.ts";

export type SignedOutNotice =
  | "none"
  | "cancelled"
  | "failed"
  | "endedByServer"
  | "connectionLost"
  | "codeExpired"
  | "codeAnswerLost";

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

export type Via = Data.TaggedEnum<{
  Browser: object;
  Getting: object;
  Shown: { readonly code: SignInCode };
  Refused429: { readonly retryAt: number; readonly wait: Wait };
}>;
export const Via = Data.taggedEnum<Via>();

export interface SignInAttempt {
  readonly id: string;
  readonly config: CloudConfig;
  readonly via: Via;
}

export type AccountRead = Data.TaggedEnum<{
  Loading: { readonly last: Option.Option<Me> };
  Unread: { readonly warning: Warning };
  Read: { readonly me: Me; readonly warning: Warning };
}>;
export const AccountRead = Data.taggedEnum<AccountRead>();

export type RowState = Data.TaggedEnum<{
  SignedOut: { readonly notice: SignedOutNotice };
  SigningIn: { readonly attempt: SignInAttempt };
  SignedIn: { readonly account: AccountRead };
}>;
export const RowState = Data.taggedEnum<RowState>();

export type AccountState = Data.TaggedEnum<{
  SignedOut: {
    readonly notice: SignedOutNotice;
    readonly revocationPending: boolean;
  };
  SigningIn: { readonly attempt: SignInAttempt };
  SignedIn: { readonly account: AccountRead };
}>;
export const AccountState = Data.taggedEnum<AccountState>();

export const accountStateOf = (
  row: RowState,
  signOut: SignOutState,
): AccountState =>
  row._tag === "SignedOut"
    ? AccountState.SignedOut({
        notice: row.notice,
        revocationPending: signOut._tag === "Queued",
      })
    : row;

export type AttemptEnd =
  | "cancelled"
  | "failed"
  | "codeExpired"
  | "codeAnswerLost";

export type AccountEvent = Data.TaggedEnum<{
  SignInStarted: {
    readonly attempt: string;
    readonly config: CloudConfig;
    readonly via: "browser" | "code";
  };
  SwitchedToCode: { readonly attempt: string; readonly config: CloudConfig };
  CodeIssued: { readonly attempt: string; readonly code: SignInCode };
  CodeRefused: { readonly attempt: string; readonly retryAt: number };
  AttemptEnded: { readonly attempt: string; readonly notice: AttemptEnd };
  AttemptSucceeded: { readonly attempt: string };
  AccountLoaded: { readonly me: Me };
  AccountLoadFailed: { readonly warning: Warning };
  YouCheckAgain: object;
  RetryTimePasses: { readonly retryAt: number };
  StartTimePasses: { readonly attempt: string; readonly retryAt: number };
  SessionRestored: object;
  SessionEndedByServer: object;
  RenewalLost: object;
  SignOutRequested: object;
}>;
export const AccountEvent = Data.taggedEnum<AccountEvent>();

const waitsFor = (state: RowState, attempt: string) =>
  state._tag === "SigningIn" && state.attempt.id === attempt;

const startsAnew = (state: RowState) =>
  state._tag === "SignedOut" ||
  (state._tag === "SigningIn" &&
    state.attempt.via._tag === "Refused429" &&
    state.attempt.via.wait === "ended");

const signingIn = (attempt: SignInAttempt) =>
  Option.some(RowState.SigningIn({ attempt }));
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

const waitEnded = (
  warning: Warning,
  retryAt: number,
): Option.Option<Warning> => {
  switch (warning._tag) {
    case "TooMany":
      return warning.wait === "running" && warning.retryAt === retryAt
        ? Option.some(Warning.TooMany({ ...warning, wait: "ended" }))
        : Option.none();
    case "Unavailable":
      return warning.wait === "running" && warning.retryAt === retryAt
        ? Option.some(Warning.Unavailable({ ...warning, wait: "ended" }))
        : Option.none();
    default:
      return Option.none();
  }
};

const codeWaitEnded = (
  state: RowState,
  attempt: string,
  retryAt: number,
): Option.Option<RowState> =>
  state._tag === "SigningIn" &&
  state.attempt.id === attempt &&
  state.attempt.via._tag === "Refused429" &&
  state.attempt.via.wait === "running" &&
  state.attempt.via.retryAt === retryAt
    ? signingIn({
        ...state.attempt,
        via: Via.Refused429({ ...state.attempt.via, wait: "ended" }),
      })
    : Option.none();

const signedInWith = (read: AccountRead) =>
  RowState.SignedIn({ account: read });

const readWaitEnded = (
  state: RowState,
  retryAt: number,
): Option.Option<RowState> =>
  state._tag === "SignedIn"
    ? Option.map(
        Option.flatMap(warningOf(state.account), (warning) =>
          waitEnded(warning, retryAt),
        ),
        (warning) => signedInWith(withWarning(state.account, warning)),
      )
    : Option.none();

export function transition(
  state: RowState,
  event: AccountEvent,
): Option.Option<RowState> {
  switch (event._tag) {
    case "SignInStarted":
      return startsAnew(state)
        ? signingIn({
            id: event.attempt,
            config: event.config,
            via: event.via === "browser" ? Via.Browser() : Via.Getting(),
          })
        : Option.none();
    case "SwitchedToCode":
      return state._tag === "SigningIn" && state.attempt.via._tag === "Browser"
        ? signingIn({
            id: event.attempt,
            config: event.config,
            via: Via.Getting(),
          })
        : Option.none();
    case "CodeIssued":
      return waitsFor(state, event.attempt) &&
        state._tag === "SigningIn" &&
        state.attempt.via._tag === "Getting"
        ? signingIn({ ...state.attempt, via: Via.Shown({ code: event.code }) })
        : Option.none();
    case "CodeRefused":
      return waitsFor(state, event.attempt) &&
        state._tag === "SigningIn" &&
        state.attempt.via._tag === "Getting"
        ? signingIn({
            ...state.attempt,
            via: Via.Refused429({ retryAt: event.retryAt, wait: "running" }),
          })
        : Option.none();
    case "AttemptEnded":
      return waitsFor(state, event.attempt)
        ? Option.some(RowState.SignedOut({ notice: event.notice }))
        : Option.none();
    case "AttemptSucceeded":
      return waitsFor(state, event.attempt)
        ? Option.some(RowState.SignedIn({ account: firstLoading() }))
        : Option.none();
    case "AccountLoaded":
      return state._tag === "SignedIn"
        ? Option.some(
            RowState.SignedIn({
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
    case "RetryTimePasses":
      return readWaitEnded(state, event.retryAt);
    case "StartTimePasses":
      return codeWaitEnded(state, event.attempt, event.retryAt);
    case "SessionRestored":
      return state._tag === "SignedOut"
        ? Option.some(RowState.SignedIn({ account: firstLoading() }))
        : Option.none();
    case "SessionEndedByServer":
      return state._tag === "SignedIn"
        ? Option.some(RowState.SignedOut({ notice: "endedByServer" }))
        : Option.none();
    case "RenewalLost":
      return state._tag === "SignedIn"
        ? Option.some(RowState.SignedOut({ notice: "connectionLost" }))
        : Option.none();
    case "SignOutRequested":
      return state._tag === "SignedIn"
        ? Option.some(RowState.SignedOut({ notice: "none" }))
        : Option.none();
  }
}

export const AccountMachine: Machine<RowState, AccountEvent> = {
  name: "Account.row",
  initial: RowState.SignedOut({ notice: "none" }),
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
