import type { Redacted } from "effect";
import { Data, Option, Schema } from "effect";

import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import type { AccountPage, CloudConfig } from "@zotlit/device-grant/cloud.ts";
import { TokenFailure } from "@zotlit/device-grant/oauth-requests.ts";
import type { RefusalKind } from "@zotlit/device-grant/refusal.ts";
import { Refusal } from "@zotlit/device-grant/refusal.ts";
import type { Machine } from "@zotlit/shared/machine";

import type { SessionEnd } from "./session-record.ts";
import type { SignOutState } from "./sign-out.ts";

export type AttemptEnd =
  | "cancelled"
  | "failed"
  | "codeExpired"
  | "codeAnswerLost";

export type SignedOutNotice = "none" | AttemptEnd;

interface KeptEnd {
  readonly end?: SessionEnd;
}

export type Wait = "running" | "ended";

export type Warning = Data.TaggedEnum<{
  None: object;
  Connection: object;
  Other: object;
  UpdateRequired: object;
  ServerFailed: { readonly requestId: string | undefined };
  PlanRequired: { readonly pricingUrl: string };
  Refused: object;
  TooMany: { readonly retryAt: number; readonly wait: Wait };
  Unavailable: { readonly retryAt: number; readonly wait: Wait };
}>;
export const Warning = Data.taggedEnum<Warning>();

export interface SignInCode {
  readonly userCode: string;
  readonly verificationUri: AccountPage;
  readonly verificationUriComplete: AccountPage;
}

export type Via = Data.TaggedEnum<{
  Browser: object;
  Getting: object;
  Shown: { readonly code: SignInCode };
  Refused: {
    readonly kind: RefusalKind;
    readonly retryAt: number;
    readonly wait: Wait;
  };
}>;
export const Via = Data.taggedEnum<Via>();

export interface SignInAttempt {
  readonly id: string;
  readonly config: CloudConfig;
  readonly via: Via;
}

export type AccountRead = Data.TaggedEnum<{
  Loading: { readonly last: Option.Option<CloudAccount> };
  Unread: { readonly warning: Warning };
  Read: { readonly me: CloudAccount; readonly warning: Warning };
}>;
export const AccountRead = Data.taggedEnum<AccountRead>();

export type RowState = Data.TaggedEnum<{
  SignedOut: KeptEnd & { readonly notice: SignedOutNotice };
  SigningIn: KeptEnd & { readonly attempt: SignInAttempt };
  SignedIn: { readonly session: string; readonly account: AccountRead };
}>;
export const RowState = Data.taggedEnum<RowState>();

export type AccountState = Data.TaggedEnum<{
  SignedOut: KeptEnd & {
    readonly notice: SignedOutNotice;
    readonly revocationPending: boolean;
  };
  SigningIn: KeptEnd & { readonly attempt: SignInAttempt };
  SignedIn: { readonly account: AccountRead };
}>;
export const AccountState = Data.taggedEnum<AccountState>();

const keptEnd = (row: RowState): KeptEnd =>
  row._tag === "SignedIn" || row.end === undefined ? {} : { end: row.end };

export function accountStateOf(
  row: RowState,
  signOut: SignOutState,
): AccountState {
  switch (row._tag) {
    case "SignedOut":
      return AccountState.SignedOut({
        ...keptEnd(row),
        notice: row.notice,
        revocationPending: signOut._tag === "Queued",
      });
    case "SigningIn":
      return row;
    case "SignedIn":
      return AccountState.SignedIn({ account: row.account });
  }
}

export type AccountEvent = Data.TaggedEnum<{
  SignInStarted: {
    readonly attempt: string;
    readonly config: CloudConfig;
    readonly via: "browser" | "code";
  };
  SwitchedToCode: { readonly attempt: string; readonly config: CloudConfig };
  CodeIssued: { readonly attempt: string; readonly code: SignInCode };
  CodeRefused: {
    readonly attempt: string;
    readonly kind: RefusalKind;
    readonly retryAt: number;
  };
  AttemptEnded: { readonly attempt: string; readonly notice: AttemptEnd };
  AttemptSucceeded: { readonly attempt: string };
  AccountLoaded: { readonly session: string; readonly me: CloudAccount };
  AccountLoadFailed: { readonly session: string; readonly warning: Warning };
  YouCheckAgain: object;
  RetryTimePasses: { readonly retryAt: number };
  StartTimePasses: { readonly attempt: string; readonly retryAt: number };
  SessionRestored: { readonly session: string };
  SessionEndedByServer: { readonly end: SessionEnd };
  EndRestored: { readonly end: SessionEnd };
  SignOutRequested: object;
}>;
export const AccountEvent = Data.taggedEnum<AccountEvent>();

const waitsFor = (state: RowState, attempt: string) =>
  state._tag === "SigningIn" && state.attempt.id === attempt;

const readFor = (state: RowState, session: string) =>
  state._tag === "SignedIn" && state.session === session
    ? Option.some(state)
    : Option.none();

const startsAnew = (state: RowState) =>
  state._tag === "SignedOut" ||
  (state._tag === "SigningIn" &&
    state.attempt.via._tag === "Refused" &&
    state.attempt.via.wait === "ended");

const signingIn = (from: RowState, attempt: SignInAttempt) =>
  Option.some(RowState.SigningIn({ ...keptEnd(from), attempt }));
const warningOf = (read: AccountRead): Option.Option<Warning> =>
  read._tag === "Loading" ? Option.none() : Option.some(read.warning);

export const lastReadOf = (read: AccountRead): Option.Option<CloudAccount> => {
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
  state.attempt.via._tag === "Refused" &&
  state.attempt.via.wait === "running" &&
  state.attempt.via.retryAt === retryAt
    ? signingIn(state, {
        ...state.attempt,
        via: Via.Refused({ ...state.attempt.via, wait: "ended" }),
      })
    : Option.none();

const signedIn = (session: string, account: AccountRead) =>
  RowState.SignedIn({ session, account });

const readWaitEnded = (
  state: RowState,
  retryAt: number,
): Option.Option<RowState> =>
  state._tag === "SignedIn"
    ? Option.map(
        Option.flatMap(warningOf(state.account), (warning) =>
          waitEnded(warning, retryAt),
        ),
        (warning) =>
          signedIn(state.session, withWarning(state.account, warning)),
      )
    : Option.none();

export function transition(
  state: RowState,
  event: AccountEvent,
): Option.Option<RowState> {
  switch (event._tag) {
    case "SignInStarted":
      return startsAnew(state)
        ? signingIn(state, {
            id: event.attempt,
            config: event.config,
            via: event.via === "browser" ? Via.Browser() : Via.Getting(),
          })
        : Option.none();
    case "SwitchedToCode":
      return state._tag === "SigningIn" && state.attempt.via._tag === "Browser"
        ? signingIn(state, {
            id: event.attempt,
            config: event.config,
            via: Via.Getting(),
          })
        : Option.none();
    case "CodeIssued":
      return waitsFor(state, event.attempt) &&
        state._tag === "SigningIn" &&
        state.attempt.via._tag === "Getting"
        ? signingIn(state, {
            ...state.attempt,
            via: Via.Shown({ code: event.code }),
          })
        : Option.none();
    case "CodeRefused":
      return waitsFor(state, event.attempt) &&
        state._tag === "SigningIn" &&
        state.attempt.via._tag === "Getting"
        ? signingIn(state, {
            ...state.attempt,
            via: Via.Refused({
              kind: event.kind,
              retryAt: event.retryAt,
              wait: "running",
            }),
          })
        : Option.none();
    case "AttemptEnded":
      return waitsFor(state, event.attempt)
        ? Option.some(
            RowState.SignedOut({ ...keptEnd(state), notice: event.notice }),
          )
        : Option.none();
    case "AttemptSucceeded":
      return waitsFor(state, event.attempt)
        ? Option.some(signedIn(event.attempt, firstLoading()))
        : Option.none();
    case "AccountLoaded":
      return Option.map(readFor(state, event.session), ({ session }) =>
        signedIn(
          session,
          AccountRead.Read({ me: event.me, warning: Warning.None() }),
        ),
      );
    case "AccountLoadFailed":
      return Option.map(readFor(state, event.session), ({ session, account }) =>
        signedIn(session, withWarning(account, event.warning)),
      );
    case "YouCheckAgain":
      return state._tag === "SignedIn" &&
        Option.exists(warningOf(state.account), (warning) =>
          checksAgain(warning),
        )
        ? Option.some(
            signedIn(
              state.session,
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
        ? Option.some(signedIn(event.session, firstLoading()))
        : Option.none();
    case "SessionEndedByServer":
      return state._tag === "SignedIn"
        ? Option.some(RowState.SignedOut({ notice: "none", end: event.end }))
        : Option.none();
    case "EndRestored":
      return state._tag === "SignedOut"
        ? Option.some(RowState.SignedOut({ notice: "none", end: event.end }))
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
  readonly code?: Redacted.Redacted<string> | undefined;
  readonly error?: string | undefined;
  readonly iss?: string | undefined;
}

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
