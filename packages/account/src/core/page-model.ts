import { Option } from "effect";

import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { shownRetryTime } from "./refusal.ts";
import { codeRefusedText } from "./sign-in-model.ts";
import type { AccountState, SignedOutNotice, Warning } from "./state.ts";
import { checksAgain } from "./state.ts";

export type AccountAction =
  | "sign-in"
  | "use-code"
  | "continue"
  | "cancel"
  | "refresh"
  | "manage-account"
  | "sign-out";

export interface AccountRow {
  readonly id: string;
  readonly name: string;
  readonly desc: string;
  readonly plan?: string;
  readonly status?: string;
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
      readonly disabled?: true;
    };

export const ACCOUNT_GROUP_ID = "settings_account";
export const ACCOUNT_ROW_ID = "settings_account_user";

const refresh = (warning: Warning): AccountRowAction => ({
  kind: "refresh",
  label: m.settings_account_refresh_action(),
  look: "icon",
  icon: "refresh-cw",
  ...(checksAgain(warning) ? {} : { disabled: true as const }),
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

const useCode = (): AccountRowAction => ({
  kind: "use-code",
  label: m.account_sign_in_use_code_action(),
  look: "plain",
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
    case "endedByServer":
      return m.settings_account_signed_out_by_server();
    case "connectionLost":
      return m.settings_account_connection_lost();
    case "codeExpired":
      return m.settings_account_code_expired();
    case "codeAnswerLost":
      return m.settings_account_code_answer_lost();
  }
}

export function warningText(warning: Warning): string | undefined {
  switch (warning._tag) {
    case "None":
      return undefined;
    case "Connection":
      return m.settings_account_load_failed_connection();
    case "Other":
      return m.settings_account_load_failed();
    case "UpdateRequired":
      return m.settings_account_update_required();
    case "ServerFailed":
      return warning.requestId === undefined
        ? m.settings_account_server_failed()
        : m.settings_account_server_failed_reference({
            requestId: warning.requestId,
          });
    case "PlanRequired":
      return m.settings_account_plan_required({
        pricingUrl: warning.pricingUrl,
      });
    case "Refused":
      return m.settings_account_refused();
    case "TooMany":
      return m.settings_account_too_many_requests({
        time: shownRetryTime(warning.retryAt),
      });
    case "Unavailable":
      return m.settings_account_unavailable({
        time: shownRetryTime(warning.retryAt),
      });
  }
}

export function identityText({ name, email }: CloudAccount): string {
  return name.trim() === ""
    ? m.settings_account_signed_in_as_email({ email })
    : m.settings_account_signed_in_as({ name, email });
}

export function planText({ plan_ends_at }: CloudAccount): string {
  return plan_ends_at === null
    ? m.settings_account_plan_none()
    : m.settings_account_plan_until({ date: plan_ends_at.getTime() });
}

export function accountRows(state: AccountState): readonly AccountRow[] {
  switch (state._tag) {
    case "SignedOut": {
      const warning = noticeText(state.notice);
      const ended =
        state.notice === "endedByServer" || state.notice === "connectionLost";
      return [
        accountRow({
          desc: m.settings_account_sign_in_desc(),
          ...(state.revocationPending
            ? { status: m.settings_account_sign_out_pending() }
            : {}),
          ...(warning === undefined ? {} : { warning }),
          actions: [
            {
              kind: "sign-in",
              label: m.settings_account_sign_in_action(),
              look: "cta",
            },
            ...(ended ? [] : [useCode()]),
          ],
        }),
      ];
    }
    case "SigningIn": {
      const { via } = state.attempt;
      return [
        accountRow({
          desc: m.settings_account_in_progress_desc(),
          ...(via._tag === "Refused"
            ? { warning: codeRefusedText(via.kind, via.retryAt) }
            : {}),
          actions: [
            {
              kind: "continue",
              label: m.settings_account_continue_action(),
              look: "cta",
            },
            {
              kind: "cancel",
              label: m.account_sign_in_cancel_action(),
              look: "plain",
            },
            ...(via._tag === "Browser" ? [useCode()] : []),
          ],
        }),
      ];
    }
    case "SignedIn": {
      switch (state.account._tag) {
        case "Loading":
          return [
            accountRow(
              Option.match(state.account.last, {
                onNone: () => ({
                  desc: m.settings_account_loading_desc(),
                  actions: [signOut()],
                }),
                onSome: (me) => ({
                  desc: identityText(me),
                  plan: planText(me),
                  status: m.settings_account_loading_desc(),
                  actions: [signOut()],
                }),
              }),
            ),
          ];
        case "Unread": {
          const { warning } = state.account;
          const text = warningText(warning);
          return [
            accountRow({
              desc: m.settings_account_session_desc(),
              ...(text === undefined ? {} : { warning: text }),
              actions: [refresh(warning), manageAccount(), signOut()],
            }),
          ];
        }
        case "Read": {
          const { me, warning } = state.account;
          const text = warningText(warning);
          return [
            accountRow({
              desc: identityText(me),
              plan: planText(me),
              ...(text === undefined ? {} : { warning: text }),
              actions: [refresh(warning), manageAccount(), signOut()],
            }),
          ];
        }
      }
    }
  }
}
