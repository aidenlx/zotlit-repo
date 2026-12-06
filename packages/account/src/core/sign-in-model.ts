import * as m from "@zotlit/plugin-messages/messages.ts";

import { failureText, noticeText, planText } from "./page-model.ts";
import type { AccountState } from "./state.ts";

export type SignInView =
  | { readonly kind: "start"; readonly warning?: string }
  | { readonly kind: "waiting" }
  | {
      readonly kind: "code";
      readonly code: string;
      readonly address: string;
      readonly link: string;
    }
  | { readonly kind: "done" };

export type AccountMenuAction = "refresh" | "manage-account" | "sign-out";

export interface AccountMenuItem {
  readonly kind: AccountMenuAction;
  readonly label: string;
  readonly icon: string;
}

export interface AccountMenu {
  readonly lines: readonly string[];
  readonly items: readonly AccountMenuItem[];
}

const shownCode = (userCode: string) =>
  userCode.length === 8
    ? `${userCode.slice(0, 4)}-${userCode.slice(4)}`
    : userCode;

export function signInView(state: AccountState): SignInView {
  switch (state._tag) {
    case "SignedOut": {
      const warning = noticeText(state.notice);
      return warning === undefined
        ? { kind: "start" }
        : { kind: "start", warning };
    }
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

const refresh = (): AccountMenuItem => ({
  kind: "refresh",
  label: m.settings_account_refresh_action(),
  icon: "refresh-cw",
});

const manageAccount = (): AccountMenuItem => ({
  kind: "manage-account",
  label: m.account_menu_manage_action(),
  icon: "external-link",
});

const signOut = (): AccountMenuItem => ({
  kind: "sign-out",
  label: m.settings_account_sign_out_action(),
  icon: "log-out",
});

export function accountMenu(state: AccountState): AccountMenu | undefined {
  if (state._tag !== "SignedIn") return undefined;
  const { account } = state;
  switch (account._tag) {
    case "Loading":
      return {
        lines: [m.settings_account_loading_desc()],
        items: [signOut()],
      };
    case "Unread":
      return {
        lines: [failureText(account.failure)],
        items: [refresh(), manageAccount(), signOut()],
      };
    case "Read":
      return {
        lines: [
          ...(account.failure === "none" ? [] : [failureText(account.failure)]),
          account.me.account.email,
          planText(account.me),
        ],
        items: [refresh(), manageAccount(), signOut()],
      };
  }
}

export function attemptEndNotice(
  before: AccountState,
  after: AccountState,
  dialogOpen: boolean,
): string | undefined {
  if (before._tag !== "SigningIn" || before.attempt.code === undefined)
    return undefined;
  if (after._tag === "SignedIn") return m.notice_account_signed_in();
  if (after._tag !== "SignedOut" || dialogOpen) return undefined;
  switch (after.notice) {
    case "code-expired":
      return m.settings_account_code_expired();
    case "failed":
      return m.notice_account_sign_in_failed();
    case "cancelled":
      return m.notice_account_sign_in_cancelled();
    case "none":
    case "ended":
      return undefined;
  }
}
