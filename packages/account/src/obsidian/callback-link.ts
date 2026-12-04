import { Effect } from "effect";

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
    yield* notifier.show(
      CallbackOutcome.$match(outcome, {
        SignedIn: () => m.notice_account_signed_in(),
        Cancelled: () => m.notice_account_sign_in_cancelled(),
        Failed: () => m.notice_account_sign_in_failed(),
      }),
    );
    return outcome;
  }),
);
