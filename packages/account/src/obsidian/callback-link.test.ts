import type { CallbackParams } from "#core/state.ts";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { expect } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { authCallbackLink } from "./callback-link.ts";

import { Account } from "#core/account.ts";
import { CallbackOutcome } from "#core/state.ts";

it.effect.each([
  [CallbackOutcome.SignedIn(), [[m.notice_account_signed_in()]]],
  [CallbackOutcome.Cancelled(), [[m.notice_account_sign_in_cancelled()]]],
  [CallbackOutcome.Withdrawn(), []],
  [
    CallbackOutcome.Failed({ reason: "unknown-state" }),
    [[m.notice_account_sign_in_link_unknown()]],
  ],
  [
    CallbackOutcome.Failed({ reason: "used" }),
    [[m.notice_account_sign_in_link_used()]],
  ],
  [
    CallbackOutcome.Failed({ reason: "expired" }),
    [[m.notice_account_sign_in_link_expired()]],
  ],
  [CallbackOutcome.Failed({ reason: "other-vault" }), []],
  [
    CallbackOutcome.Failed({ reason: "exchange" }),
    [[m.notice_account_sign_in_failed()]],
  ],
] as const)(
  "hands the callback of the link to the account and shows the notice of its outcome, and none for an attempt that no longer waits or that another vault started %#",
  ([outcome, notices]) =>
    Effect.gen(function* () {
      const received: CallbackParams[] = [];
      const notifier = testNotifier();

      const answer = yield* authCallbackLink
        .handle({
          action: "zotlit-auth/callback",
          state: "state-1",
          code: "code-1",
          iss: "https://account.test/api/auth",
        })
        .pipe(
          Effect.provide([
            notifier.layer,
            Layer.mock(Account)({
              receiveCallback: (params) =>
                Effect.sync(() => {
                  received.push(params);
                  return outcome;
                }),
              api: stubService<Account["Service"]["api"]>("Account.api", {}),
            }),
          ]),
        );

      expect(answer).toEqual(outcome);
      expect(received).toEqual([
        {
          state: "state-1",
          code: "code-1",
          error: undefined,
          iss: "https://account.test/api/auth",
        },
      ]);
      expect(notifier.notices.map(({ messages }) => messages)).toEqual(notices);
    }),
);
