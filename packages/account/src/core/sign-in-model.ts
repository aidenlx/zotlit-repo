import * as m from "@zotlit/plugin-messages/messages.ts";

import type { AccountState } from "./state.ts";

export type SignInView =
  | { readonly kind: "start" }
  | { readonly kind: "waiting" }
  | {
      readonly kind: "code";
      readonly code: string;
      readonly address: string;
      readonly link: string;
    }
  | { readonly kind: "done" };

export type EntryAction = "reveal-account-row" | "sign-in";

const shownCode = (userCode: string) =>
  userCode.length === 8
    ? `${userCode.slice(0, 4)}-${userCode.slice(4)}`
    : userCode;

export function signInView(state: AccountState): SignInView {
  switch (state._tag) {
    case "SignedOut":
      return { kind: "start" };
    case "SigningIn": {
      const { code } = state.attempt;
      return code === undefined
        ? { kind: "waiting" }
        : {
            kind: "code",
            code: shownCode(code.userCode),
            address: code.verificationUri,
            link: code.verificationUriComplete,
          };
    }
    case "SignedIn":
      return { kind: "done" };
  }
}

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

export function attemptEndNotice(
  before: AccountState,
  after: AccountState,
): string | undefined {
  if (before._tag !== "SigningIn" || before.attempt.code === undefined)
    return undefined;
  if (after._tag === "SignedIn") return m.notice_account_signed_in();
  if (after._tag !== "SignedOut") return undefined;
  switch (after.notice) {
    case "code-expired":
      return m.settings_account_code_expired();
    case "failed":
      return m.notice_account_sign_in_failed();
    case "cancelled":
      return m.notice_account_sign_in_cancelled();
    case "none":
    case "endedByServer":
    case "connectionLost":
      return undefined;
  }
}
