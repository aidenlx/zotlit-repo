import { Effect, Option } from "effect";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { protocolHandler } from "@zotlit/plugin-shell/obsidian/feature.ts";

import { Account } from "#core/account.ts";
import { authCallbackAction } from "#core/callback-action.ts";
import { CallbackOutcome } from "#core/state.ts";

export const authCallbackLink = protocolHandler(authCallbackAction, (data) =>
  Effect.gen(function* () {
    const account = yield* Account;
    const notifier = yield* Notifier;
    const outcome = yield* account.receiveCallback({
      state: data.state,
      code: data.code,
      error: data.error,
      iss: data.iss,
    });
    const notice = CallbackOutcome.$match(outcome, {
      SignedIn: () => Option.some(m.notice_account_signed_in()),
      Cancelled: () => Option.some(m.notice_account_sign_in_cancelled()),
      Withdrawn: () => Option.none(),
      Failed: ({ reason }) => {
        switch (reason) {
          case "other-vault":
            return Option.none();
          case "expired":
            return Option.some(m.notice_account_sign_in_link_expired());
          case "used":
            return Option.some(m.notice_account_sign_in_link_used());
          case "unknown-state":
            return Option.some(m.notice_account_sign_in_link_unknown());
          default:
            return Option.some(m.notice_account_sign_in_failed());
        }
      },
    });
    if (Option.isSome(notice)) yield* notifier.show(notice.value);
    return outcome;
  }),
);
