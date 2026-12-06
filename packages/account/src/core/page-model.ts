import type { Me } from "@zotlit/cloud-contract";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { AccountState, ReadFailure, SignedOutNotice } from "./state.ts";

export type AccountAction =
  | "sign-in"
  | "continue"
  | "refresh"
  | "manage-account"
  | "sign-out";

export interface AccountRow {
  readonly id: string;
  readonly name: string;
  readonly desc: string;
  readonly plan?: string;
  readonly warning?: string;
  readonly actions?: readonly AccountRowAction[];
}

export type AccountRowAction =
  | {
      readonly kind: AccountAction;
      readonly label: string;
      readonly look: "cta" | "plain" | "destructive";
    }
  | {
      readonly kind: AccountAction;
      readonly label: string;
      readonly look: "icon";
      readonly icon: string;
    };

export const ACCOUNT_GROUP_ID = "settings_account";
export const ACCOUNT_ROW_ID = "settings_account_user";

const refresh = (): AccountRowAction => ({
  kind: "refresh",
  label: m.settings_account_refresh_action(),
  look: "icon",
  icon: "refresh-cw",
});

const manageAccount = (): AccountRowAction => ({
  kind: "manage-account",
  label: m.settings_account_manage_action(),
  look: "plain",
});

const signOut = (): AccountRowAction => ({
  kind: "sign-out",
  label: m.settings_account_sign_out_action(),
  look: "destructive",
});

const accountRow = (row: Omit<AccountRow, "id" | "name">): AccountRow => ({
  id: ACCOUNT_ROW_ID,
  name: m.settings_account_name(),
  ...row,
});

export function noticeText(notice: SignedOutNotice): string | undefined {
  switch (notice) {
    case "none":
      return undefined;
    case "cancelled":
      return m.settings_account_sign_in_cancelled();
    case "failed":
      return m.settings_account_sign_in_failed();
    case "ended":
      return m.settings_account_sign_in_ended();
    case "code-expired":
      return m.settings_account_code_expired();
  }
}

export const failureText = (failure: ReadFailure) =>
  failure === "connection"
    ? m.settings_account_load_failed_connection()
    : m.settings_account_load_failed();

export function identityText({ account: { name, email } }: Me): string {
  return name.trim() === ""
    ? m.settings_account_signed_in_as_email({ email })
    : m.settings_account_signed_in_as({ name, email });
}

export function planText({ planUntil }: Me): string {
  return planUntil === null
    ? m.settings_account_plan_none()
    : m.settings_account_plan_until({ date: planUntil.getTime() });
}

export function accountRows(state: AccountState): readonly AccountRow[] {
  switch (state._tag) {
    case "SignedOut": {
      const warning = noticeText(state.notice);
      return [
        accountRow({
          desc: m.settings_account_sign_in_desc(),
          ...(warning === undefined ? {} : { warning }),
          actions: [
            {
              kind: "sign-in",
              label: m.settings_account_sign_in_action(),
              look: "cta",
            },
          ],
        }),
      ];
    }
    case "SigningIn":
      return [
        accountRow({
          desc: m.settings_account_in_progress_desc(),
          actions: [
            {
              kind: "continue",
              label: m.settings_account_continue_action(),
              look: "cta",
            },
          ],
        }),
      ];
    case "SignedIn": {
      switch (state.account._tag) {
        case "Loading":
          return [
            accountRow({
              desc: m.settings_account_loading_desc(),
              actions: [signOut()],
            }),
          ];
        case "Unread":
          return [
            accountRow({
              desc: m.settings_account_session_desc(),
              warning: failureText(state.account.failure),
              actions: [refresh(), manageAccount(), signOut()],
            }),
          ];
        case "Read": {
          const { me, failure } = state.account;
          return [
            accountRow({
              desc: identityText(me),
              plan: planText(me),
              ...(failure === "none" ? {} : { warning: failureText(failure) }),
              actions: [refresh(), manageAccount(), signOut()],
            }),
          ];
        }
      }
    }
  }
}
