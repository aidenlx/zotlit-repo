import type { CallbackParams } from "#core/state.ts";
import { it } from "@effect/vitest";
import { Duration, Effect, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  authCallbackLink,
  FOCUS_WAIT,
  signedOutLink,
} from "./callback-link.ts";
import { SignInSurface } from "./sign-in-surface.ts";

import { Account } from "#core/account.ts";
import { cloudConfig } from "#core/cloud.ts";
import { AccountState, CallbackOutcome } from "#core/state.ts";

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
            layerTestObsidianEnv(),
            Layer.mock(Account)({
              state: Effect.succeed(AccountState.SignedOut({ notice: "none" })),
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

describe("the window of the Sign-in dialog after the callback", () => {
  type ElectronHostWindow = Window & {
    readonly electronWindow: {
      isMinimized(): boolean;
      restore(): void;
      focus(): void;
    };
  };

  const signingIn = (id: string) =>
    AccountState.SigningIn({ attempt: { id, config: cloudConfig("beta") } });

  const dialogWindow = (minimized: boolean, focused = false) => {
    const calls: string[] = [];
    const listeners = new Set<EventListener>();
    const win = stubService<ElectronHostWindow>("Window", {
      document: stubService<Document>("Document", {
        hasFocus: () => focused,
      }),
      electronWindow: {
        isMinimized: () => minimized,
        restore: () => calls.push("restore"),
        focus: () => calls.push("focus"),
      },
      addEventListener: (
        type: string,
        listener: EventListenerOrEventListenerObject,
      ) => {
        if (type === "focus" && typeof listener === "function")
          listeners.add(listener);
      },
      removeEventListener: (
        type: string,
        listener: EventListenerOrEventListenerObject,
      ) => {
        if (typeof listener === "function") listeners.delete(listener);
      },
    });
    const takeFocus = () => {
      const once = [...listeners];
      listeners.clear();
      for (const listener of once) listener(new Event("focus"));
    };
    return { win, calls, listeners, takeFocus };
  };

  const receive = (options: {
    readonly state: AccountState;
    readonly win: Option.Option<Window>;
    readonly mobile?: boolean;
    readonly onReceive?: () => void;
  }) =>
    authCallbackLink
      .handle({
        action: "zotlit-auth/callback",
        state: "state-1",
        code: "code-1",
        iss: "https://account.test/api/auth",
      })
      .pipe(
        Effect.provide([
          testNotifier().layer,
          layerTestObsidianEnv({ mobile: options.mobile ?? false }),
          Layer.mock(SignInSurface)({ window: Effect.succeed(options.win) }),
          Layer.mock(Account)({
            state: Effect.succeed(options.state),
            receiveCallback: () =>
              Effect.sync(() => {
                options.onReceive?.();
                return CallbackOutcome.SignedIn();
              }),
            api: stubService<Account["Service"]["api"]>("Account.api", {}),
          }),
        ]),
      );

  it.effect(
    "brings the window of the Sign-in dialog to the front, restored, and handles the callback once that window takes the focus, so its notice shows there, when the dialog waits for this attempt",
    () =>
      Effect.gen(function* () {
        const { win, calls, listeners, takeFocus } = dialogWindow(true);

        const handled = yield* receive({
          state: signingIn("state-1"),
          win: Option.some(win),
          onReceive: () => calls.push("receive"),
        }).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        expect(calls).toEqual(["restore", "focus"]);

        takeFocus();
        yield* Fiber.join(handled);

        expect(calls).toEqual(["restore", "focus", "receive"]);
        expect(listeners.size).toBe(0);
      }),
  );

  it.effect(
    "handles the callback after the focus wait when the window of the Sign-in dialog takes no focus",
    () =>
      Effect.gen(function* () {
        const { win, calls, listeners } = dialogWindow(false);

        const handled = yield* receive({
          state: signingIn("state-1"),
          win: Option.some(win),
          onReceive: () => calls.push("receive"),
        }).pipe(Effect.forkChild);
        yield* TestClock.adjust(
          Duration.subtract(FOCUS_WAIT, Duration.millis(1)),
        );
        expect(calls).toEqual(["focus"]);

        yield* TestClock.adjust(Duration.millis(1));
        yield* Fiber.join(handled);

        expect(calls).toEqual(["focus", "receive"]);
        expect(listeners.size).toBe(0);
      }),
  );

  it.effect(
    "handles the callback as before, with no focus, when the window of the dialog cannot be focused",
    () =>
      Effect.gen(function* () {
        const calls: string[] = [];

        yield* receive({
          state: signingIn("state-1"),
          win: Option.some(stubService<Window>("Window", {})),
          onReceive: () => calls.push("receive"),
        });

        expect(calls).toEqual(["receive"]);
      }),
  );

  const unshown: {
    readonly when: string;
    readonly state: AccountState;
    readonly open: boolean;
    readonly mobile: boolean;
    readonly focused?: boolean;
  }[] = [
    {
      when: "the vault is signed out",
      state: AccountState.SignedOut({ notice: "none" }),
      open: true,
      mobile: false,
    },
    {
      when: "another attempt waits",
      state: signingIn("state-2"),
      open: true,
      mobile: false,
    },
    {
      when: "no Sign-in dialog is open",
      state: signingIn("state-1"),
      open: false,
      mobile: false,
    },
    {
      when: "the window of the dialog has the focus already",
      state: signingIn("state-1"),
      open: true,
      mobile: false,
      focused: true,
    },
    {
      when: "the app runs on Obsidian Mobile",
      state: signingIn("state-1"),
      open: true,
      mobile: true,
    },
  ];

  it.effect.each(unshown)(
    "leaves each window where it is when $when",
    ({ state, open, mobile, focused }) =>
      Effect.gen(function* () {
        const { win, calls } = dialogWindow(false, focused);

        yield* receive({
          state,
          win: open ? Option.some(win) : Option.none(),
          mobile,
        });

        expect(calls).toEqual([]);
      }),
  );
});

it.effect(
  "hands the state of the sign-out return to the account and shows no notice",
  () =>
    Effect.gen(function* () {
      const received: (string | undefined)[] = [];
      const notifier = testNotifier();

      yield* signedOutLink
        .handle({ action: "zotlit-auth/signed-out", state: "state-1" })
        .pipe(
          Effect.provide([
            notifier.layer,
            Layer.mock(Account)({
              receiveSignedOut: (state) =>
                Effect.sync(() => {
                  received.push(state);
                }),
              api: stubService<Account["Service"]["api"]>("Account.api", {}),
            }),
          ]),
        );

      expect(received).toEqual(["state-1"]);
      expect(notifier.notices).toEqual([]);
    }),
);
