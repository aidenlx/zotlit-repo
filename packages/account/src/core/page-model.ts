import type { Me } from "@zotlit/cloud-contract";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { AccountState, ReadFailure, SignedOutNotice } from "./state.ts";

export type AccountAction =
  | "sign-in"
  | "sign-in-code"
  | "cancel"
  | "refresh"
  | "sign-out";

export type AccountShortcut =
  | {
      readonly kind: "open-code-page";
      readonly label: string;
      readonly primary: boolean;
    }
  | {
      readonly kind: "copy";
      readonly label: string;
      readonly text: string;
      readonly copied: string;
    };

export interface AccountRow {
  readonly id: string;
  readonly name: string;
  readonly desc: string;
  readonly warning?: string;
  readonly code?: string;
  readonly shortcuts?: readonly AccountShortcut[];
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
  desc: "",
  action: {
    kind: "sign-out",
    label: m.settings_account_sign_out_action(),
    primary: false,
  },
});

function noticeText(notice: SignedOutNotice): string | undefined {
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

const failureText = (failure: ReadFailure) =>
  failure === "connection"
    ? m.settings_account_load_failed_connection()
    : m.settings_account_load_failed();

export function planText({ planUntil }: Me): string {
  return planUntil === null
    ? m.settings_account_plan_none()
    : m.settings_account_plan_until({ date: planUntil.getTime() });
}

const shownCode = (userCode: string) =>
  userCode.length === 8
    ? `${userCode.slice(0, 4)}-${userCode.slice(4)}`
    : userCode;

export function accountRows(state: AccountState): readonly AccountRow[] {
  switch (state._tag) {
    case "SignedOut": {
      const warning = noticeText(state.notice);
      return [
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
    case "SigningIn": {
      const cancel = {
        kind: "cancel",
        label: m.settings_account_cancel_action(),
        primary: false,
      } as const;
      const { code } = state.attempt;
      if (code !== undefined) {
        const shown = shownCode(code.userCode);
        return [
          {
            id: "settings_account_code",
            name: m.settings_account_code_name(),
            desc: m.settings_account_code_desc({
              address: code.verificationUri,
            }),
            code: shown,
            shortcuts: [
              {
                kind: "open-code-page",
                label: m.settings_account_code_open_action(),
                primary: true,
              },
              {
                kind: "copy",
                label: m.settings_account_code_copy_link_action(),
                text: code.verificationUriComplete,
                copied: m.settings_account_code_link_copied(),
              },
              {
                kind: "copy",
                label: m.settings_account_code_copy_action(),
                text: shown,
                copied: m.settings_account_code_copied(),
              },
            ],
            action: cancel,
          },
        ];
      }
      return [
        {
          id: "settings_account_waiting",
          name: m.settings_account_sign_in_name(),
          desc: m.settings_account_waiting_desc(),
          action: cancel,
        },
        {
          id: "settings_account_use_code",
          name: m.settings_account_use_code_name(),
          desc: m.settings_account_use_code_desc(),
          action: {
            kind: "sign-in-code",
            label: m.settings_account_use_code_action(),
            primary: false,
          },
        },
      ];
    }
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
