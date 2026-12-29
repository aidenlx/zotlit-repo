import type { AccountState, CallbackOutcome, Via } from "#core/state.ts";

import type { RefusalKind } from "@zotlit/device-grant/refusal.ts";
import { shownRetryTime } from "@zotlit/device-grant/refusal.ts";
import { timeText } from "@zotlit/obsidian-kit/date-text.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

export type SignInView =
  | { readonly kind: "start" }
  | { readonly kind: "waiting" }
  | { readonly kind: "getting" }
  | {
      readonly kind: "code";
      readonly code: string;
      readonly address: string;
      readonly link: string;
    }
  | {
      readonly kind: "refused";
      readonly text: string;
      readonly tryAgain: "off" | "on";
    }
  | { readonly kind: "done" };

export type EntryAction = "reveal-account-row" | "sign-in";

const shownCode = (userCode: string) =>
  userCode.length === 8
    ? `${userCode.slice(0, 4)}-${userCode.slice(4)}`
    : userCode;

export const retryTimeText = (retryAt: number): string =>
  timeText(Temporal.Instant.fromEpochMilliseconds(shownRetryTime(retryAt)));

export const codeRefusedText = (kind: RefusalKind, retryAt: number): string =>
  kind === "limit"
    ? m.account_sign_in_code_refused({ time: retryTimeText(retryAt) })
    : m.settings_account_unavailable({ time: retryTimeText(retryAt) });

function attemptView(via: Via): SignInView {
  switch (via._tag) {
    case "Browser":
      return { kind: "waiting" };
    case "Getting":
      return { kind: "getting" };
    case "Shown":
      return {
        kind: "code",
        code: shownCode(via.code.userCode),
        address: via.code.verificationUri,
        link: via.code.verificationUriComplete,
      };
    case "Refused":
      return {
        kind: "refused",
        text: codeRefusedText(via.kind, via.retryAt),
        tryAgain: via.wait === "ended" ? "on" : "off",
      };
  }
}

export function signInView(state: AccountState): SignInView {
  switch (state._tag) {
    case "SignedOut":
      return { kind: "start" };
    case "SigningIn":
      return attemptView(state.attempt.via);
    case "SignedIn":
      return { kind: "done" };
  }
}

export const closesDialog = (
  before: AccountState,
  after: AccountState,
): boolean =>
  after._tag === "SignedIn" ||
  (before._tag === "SigningIn" &&
    before.attempt.via._tag === "Getting" &&
    after._tag === "SignedOut" &&
    (after.notice === "cancelled" || after.notice === "codeAnswerLost"));

export const entryAction = (state: AccountState): EntryAction =>
  state._tag === "SignedIn" ? "reveal-account-row" : "sign-in";

export const revealsAccountRow = (
  before: AccountState,
  after: AccountState,
  {
    startedInSettings,
    desktop,
  }: { startedInSettings: boolean; desktop: boolean },
): boolean =>
  desktop &&
  startedInSettings &&
  before._tag === "SigningIn" &&
  after._tag === "SignedIn";

export const startEndNotice = (
  before: AccountState,
  after: AccountState,
): string | undefined =>
  after !== before && after._tag === "SignedOut" && after.notice === "failed"
    ? m.notice_account_sign_in_failed()
    : undefined;

function browserEndNotice(after: AccountState): string | undefined {
  return after._tag === "SignedOut" && after.notice === "cancelled"
    ? m.notice_account_sign_in_cancelled()
    : undefined;
}

function codeEndNotice(after: AccountState): string | undefined {
  if (after._tag === "SignedIn") return m.notice_account_signed_in();
  if (after._tag !== "SignedOut") return undefined;
  switch (after.notice) {
    case "codeExpired":
      return m.settings_account_code_expired();
    case "failed":
      return m.notice_account_sign_in_failed();
    case "none":
    case "cancelled":
    case "endedByReuse":
    case "endedBySignOut":
    case "endedByPassword":
    case "endedByServer":
    case "codeAnswerLost":
      return undefined;
  }
}

export function attemptEndNotice(
  before: AccountState,
  after: AccountState,
): string | undefined {
  if (before._tag !== "SigningIn") return undefined;
  switch (before.attempt.via._tag) {
    case "Browser":
      return browserEndNotice(after);
    case "Shown":
      return codeEndNotice(after);
    case "Getting":
    case "Refused":
      return undefined;
  }
}

export function callbackNotice(
  outcome: CallbackOutcome,
  state: AccountState,
): string | undefined {
  const signedIn = state._tag === "SignedIn";
  switch (outcome._tag) {
    case "SignedIn":
      return signedIn ? m.notice_account_signed_in() : undefined;
    case "Withdrawn":
      return m.notice_account_sign_in_withdrawn();
    case "Failed":
      switch (outcome.reason) {
        case "other-vault":
          return undefined;
        case "unknown-state":
          return signedIn ? undefined : m.notice_account_sign_in_link_unknown();
        case "expired":
          return m.notice_account_sign_in_link_expired();
        case "used":
          return m.notice_account_sign_in_link_used();
        case "issuer":
        case "refused":
        case "exchange":
          return m.notice_account_sign_in_failed();
      }
  }
}
