import type { Me } from "@zotlit/cloud-contract";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type {
  AccountState,
  ReadFailure,
  RevocationNotice,
  SignedOutNotice,
} from "./state.ts";

export type AccountAction =
  | "sign-in"
  | "cancel"
  | "refresh"
  | "sign-out"
  | "retry-revocation";

export interface AccountRow {
  readonly id: string;
  readonly name: string;
  readonly desc: string;
  readonly warning?: string;
  readonly action?: {
    readonly kind: AccountAction;
    readonly label: string;
    readonly primary: boolean;
  };
}

const refresh = {
  kind: "refresh",
  label: m.settings_account_refresh_action(),
  primary: false,
} as const;

const signOutRow = (): AccountRow => ({
  id: "settings_account_sign_out",
  name: m.settings_account_sign_out_name(),
  desc: m.settings_account_sign_out_desc(),
  action: {
    kind: "sign-out",
    label: m.settings_account_sign_out_action(),
    primary: false,
  },
});

function revocationRow(notice: RevocationNotice): AccountRow {
  const row = {
    id: "settings_account_revocation",
    name: m.settings_account_revocation_name(),
  };
  switch (notice) {
    case "revoked":
      return { ...row, desc: m.settings_account_revoked() };
    case "revoke-retry":
      return {
        ...row,
        desc: "",
        warning: m.settings_account_revoke_retry(),
        action: {
          kind: "retry-revocation",
          label: m.settings_account_revoke_retry_action(),
          primary: false,
        },
      };
  }
}

export function revocationNotice(state: AccountState): string | undefined {
  return state._tag === "SignedOut" && state.notice === "revoked"
    ? m.settings_account_revoked()
    : undefined;
}

function noticeText(notice: SignedOutNotice): string | undefined {
  switch (notice) {
    case "none":
    case "revoked":
    case "revoke-retry":
      return undefined;
    case "cancelled":
      return m.settings_account_sign_in_cancelled();
    case "failed":
      return m.settings_account_sign_in_failed();
    case "ended":
      return m.settings_account_sign_in_ended();
  }
}

const failureText = (failure: ReadFailure) =>
  failure === "connection"
    ? m.settings_account_load_failed_connection()
    : m.settings_account_load_failed();

export function planText({ planUntil }: Me): string {
  return planUntil === null
    ? m.settings_account_plan_none()
    : m.settings_account_plan_until({ date: planUntil.getTime() });
}

export function accountRows(state: AccountState): readonly AccountRow[] {
  switch (state._tag) {
    case "SignedOut": {
      const warning = noticeText(state.notice);
      const { notice } = state;
      return [
        ...(notice === "revoked" || notice === "revoke-retry"
          ? [revocationRow(notice)]
          : []),
        {
          id: "settings_account_sign_in",
          name: m.settings_account_sign_in_name(),
          desc: m.settings_account_sign_in_desc(),
          ...(warning === undefined ? {} : { warning }),
          action: {
            kind: "sign-in",
            label: m.settings_account_sign_in_action(),
            primary: true,
          },
        },
      ];
    }
    case "SigningIn":
      return [
        {
          id: "settings_account_waiting",
          name: m.settings_account_sign_in_name(),
          desc: m.settings_account_waiting_desc(),
          action: {
            kind: "cancel",
            label: m.settings_account_cancel_action(),
            primary: false,
          },
        },
      ];
    case "SignedIn": {
      const account = {
        id: "settings_account_email",
        name: m.settings_account_email_name(),
      };
      switch (state.account._tag) {
        case "Loading":
          return [
            { ...account, desc: m.settings_account_loading_desc() },
            signOutRow(),
          ];
        case "Unread":
          return [
            {
              ...account,
              desc: "",
              warning: failureText(state.account.failure),
              action: refresh,
            },
            signOutRow(),
          ];
        case "Read": {
          const { me, failure } = state.account;
          return [
            {
              ...account,
              desc: me.account.email,
              ...(failure === "none" ? {} : { warning: failureText(failure) }),
              action: refresh,
            },
            {
              id: "settings_account_plan",
              name: m.settings_account_plan_name(),
              desc: planText(me),
            },
            signOutRow(),
          ];
        }
      }
    }
  }
}
