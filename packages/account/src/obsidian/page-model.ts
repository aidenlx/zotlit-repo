import type { SessionEnd } from "#core/session-record.ts";
import type {
  AccountRead,
  AccountState,
  SignedOutNotice,
  Warning,
} from "#core/state.ts";
import type { Data } from "effect";
import { DateTime, Option } from "effect";

import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import { dateText } from "@zotlit/obsidian-kit/date-text.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { StorageUsageWords } from "@zotlit/shared/storage-usage";
import { storageUsageWords } from "@zotlit/shared/storage-usage";

import { codeRefusedText, retryTimeText } from "./sign-in-model.ts";

import { checksAgain, lastReadOf } from "#core/state.ts";

export type AccountAction =
  | "sign-in"
  | "use-code"
  | "continue"
  | "cancel"
  | "refresh"
  | "manage-account"
  | "open-files"
  | "see-plans"
  | "sign-out";

export interface AccountRow {
  readonly id: string;
  readonly name: string;
  readonly desc: string;
  readonly plan?: string;
  readonly status?: string;
  readonly warning?: string;
  readonly nextStep?: string;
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
export const STORAGE_ROW_ID = "settings_account_storage";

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

export function sessionEndText(end: SessionEnd): string {
  switch (end) {
    case "endedByReuse":
      return m.settings_account_ended_by_reuse();
    case "endedBySignOut":
      return m.settings_account_ended_by_sign_out();
    case "endedByPassword":
      return m.settings_account_ended_by_password();
    case "endedByServer":
      return m.settings_account_signed_out_by_server();
  }
}

export function noticeText(notice: SignedOutNotice): string | undefined {
  switch (notice) {
    case "none":
      return undefined;
    case "cancelled":
      return m.settings_account_sign_in_cancelled();
    case "failed":
      return m.settings_account_sign_in_failed();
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
        time: retryTimeText(warning.retryAt),
      });
    case "Unavailable":
      return m.settings_account_unavailable({
        time: retryTimeText(warning.retryAt),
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
    : m.settings_account_plan_until({
        date: dateText(toInstant(DateTime.fromDateUnsafe(plan_ends_at))),
      });
}

function signedInRow(read: AccountRead): AccountRow {
  switch (read._tag) {
    case "Loading":
      return accountRow({
        desc: m.settings_account_loading_desc(),
        actions: [signOut()],
      });
    case "Unread": {
      const text = warningText(read.warning);
      return accountRow({
        desc: m.settings_account_session_desc(),
        ...(text === undefined ? {} : { warning: text }),
        actions: [refresh(read.warning), manageAccount(), signOut()],
      });
    }
    case "Read": {
      const text = warningText(read.warning);
      return accountRow({
        desc: identityText(read.me),
        plan: planText(read.me),
        ...(text === undefined ? {} : { warning: text }),
        actions: [refresh(read.warning), manageAccount(), signOut()],
      });
    }
  }
}

const storageRow = (row: Omit<AccountRow, "id" | "name">): AccountRow => ({
  id: STORAGE_ROW_ID,
  name: m.settings_account_storage_name(),
  ...row,
});

const openFiles = (): AccountRowAction => ({
  kind: "open-files",
  label: m.settings_account_storage_files_action(),
  look: "plain",
});

const roomNote = ({
  room,
  left,
}: StorageUsageWords): Pick<AccountRow, "status" | "warning" | "nextStep"> => {
  switch (room) {
    case "space":
      return {};
    case "near":
      return {
        status: m.settings_account_storage_near({ left }),
        nextStep: m.settings_account_storage_make_space(),
      };
    case "full":
      return {
        warning: m.settings_account_storage_full(),
        nextStep: m.settings_account_storage_make_space(),
      };
  }
};

function storageRows(read: AccountRead): readonly AccountRow[] {
  const last = lastReadOf(read);
  if (Option.isNone(last))
    return [
      storageRow(
        read._tag === "Loading"
          ? {
              desc: m.settings_account_storage_loading(),
              actions: [openFiles()],
            }
          : {
              desc: "",
              warning: m.settings_account_storage_unread(),
              actions: [openFiles()],
            },
      ),
    ];
  const { storage, plan_ends_at } = last.value;
  if (storage === null)
    return [
      storageRow({
        desc: m.settings_account_storage_no_plan(),
        actions: [
          {
            kind: "see-plans",
            label: m.settings_account_storage_plans_action(),
            look: "plain",
          },
        ],
      }),
    ];
  const words = storageUsageWords(storage.used_bytes, storage.quota_bytes);
  return [
    storageRow({
      desc: m.settings_account_storage_usage({
        used: words.used,
        limit: words.limit,
      }),
      ...(plan_ends_at === null
        ? { status: m.settings_account_storage_ended() }
        : roomNote(words)),
      actions: [openFiles()],
    }),
  ];
}

function signedOutLines({
  notice,
  end,
}: Data.TaggedEnum.Value<AccountState, "SignedOut">): Pick<
  AccountRow,
  "warning" | "nextStep"
> {
  const attempt = noticeText(notice);
  if (end === undefined)
    return attempt === undefined ? {} : { warning: attempt };
  return {
    warning: sessionEndText(end),
    ...(attempt === undefined ? {} : { nextStep: attempt }),
  };
}

export function accountRows(state: AccountState): readonly AccountRow[] {
  switch (state._tag) {
    case "SignedOut": {
      return [
        accountRow({
          desc: m.settings_account_sign_in_desc(),
          ...(state.revocationPending
            ? { status: m.settings_account_sign_out_pending() }
            : {}),
          ...signedOutLines(state),
          actions: [
            {
              kind: "sign-in",
              label: m.settings_account_sign_in_action(),
              look: "cta",
            },
            state.end === undefined ? useCode() : manageAccount(),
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
    case "SignedIn":
      return [signedInRow(state.account), ...storageRows(state.account)];
  }
}
