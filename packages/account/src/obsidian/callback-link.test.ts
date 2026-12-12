import type { CallbackParams } from "#core/state.ts";
import { it } from "@effect/vitest";
import {
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
} from "effect";
import { TestClock } from "effect/testing";
import type { App, PluginManifest, SettingsModal, SettingTab } from "obsidian";
import { describe, expect } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  accountLink,
  authCallbackLink,
  FOCUS_WAIT,
  signedOutLink,
} from "./callback-link.ts";
import { SignInSurface } from "./sign-in-surface.ts";

import { Account } from "#core/account.ts";
import { cloudConfig } from "#core/cloud.ts";
import { ACCOUNT_GROUP_ID, ACCOUNT_ROW_ID } from "#core/page-model.ts";
import {
  AccountRead,
  AccountState,
  CallbackOutcome,
  Via,
} from "#core/state.ts";

it.effect.each([
  [CallbackOutcome.SignedIn(), [[m.notice_account_signed_in()]]],
  [CallbackOutcome.Withdrawn(), [[m.notice_account_sign_in_withdrawn()]]],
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
  [
    CallbackOutcome.Failed({ reason: "issuer" }),
    [[m.notice_account_sign_in_failed()]],
  ],
] as const)(
  "hands the callback of the link to the account and shows the notice of its outcome, and none for an attempt that another vault started %#",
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
              state: Effect.succeed(
                outcome._tag === "SignedIn"
                  ? AccountState.SignedIn({
                      account: AccountRead.Loading({ last: Option.none() }),
                    })
                  : AccountState.SignedOut({
                      notice: "none",
                      revocationPending: false,
                    }),
              ),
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
      expect(
        received.map(({ code, ...params }) => ({
          ...params,
          code: code === undefined ? undefined : Redacted.value(code),
        })),
      ).toEqual([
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

type ElectronHostWindow = Window & {
  readonly electronWindow: {
    isMinimized(): boolean;
    restore(): void;
    focus(): void;
  };
};
const settingsWindow = (minimized: boolean) => {
  const calls: string[] = [];
  const listeners = new Set<EventListener>();
  const focused = Deferred.makeUnsafe<void>();
  const win = stubService<ElectronHostWindow>("Window", {
    electronWindow: {
      isMinimized: () => minimized,
      restore: () => calls.push("restore"),
      focus: () => {
        calls.push("focus");
        Deferred.doneUnsafe(focused, Exit.void);
      },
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
  return {
    win,
    calls,
    listeners,
    takeFocus,
    waitsForFocus: Deferred.await(focused),
  };
};

describe("the settings window after the callback", () => {
  type ShownSettings = Partial<
    Pick<SettingsModal, "activeTab" | "getPopoutWindow" | "isOpen">
  >;

  const signingIn = (id: string) =>
    AccountState.SigningIn({
      attempt: { id, config: cloudConfig("beta"), via: Via.Browser() },
    });
  const tab = (id: string) => stubService<SettingTab>("SettingTab", { id });

  const shownSettings = (win: Window, shown: ShownSettings) =>
    stubService<SettingsModal>("SettingsModal", {
      activeTab: tab("zotlit"),
      getPopoutWindow: () => win,
      isOpen: true,
      ...shown,
    });

  const receive = (options: {
    readonly state: AccountState;
    readonly setting: SettingsModal;
    readonly startedInSettings?: boolean;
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
          Layer.succeed(
            PluginHost,
            stubService<PluginHost["Service"]>("PluginHost", {
              app: stubService<App>("App", { setting: options.setting }),
              manifest: stubService<PluginManifest>("Manifest", {
                id: "zotlit",
              }),
            }),
          ),
          Layer.mock(SignInSurface)({
            startedInSettings: Effect.succeed(
              options.startedInSettings ?? true,
            ),
          }),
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
    "brings the settings window that shows ZotLit to the front, restored, and handles the callback once that window takes the focus, so its notice shows there, when the settings started this attempt",
    () =>
      Effect.gen(function* () {
        const { win, calls, listeners, takeFocus, waitsForFocus } =
          settingsWindow(true);

        const handled = yield* receive({
          state: signingIn("state-1"),
          setting: shownSettings(win, {}),
          onReceive: () => calls.push("receive"),
        }).pipe(Effect.forkChild);
        yield* waitsForFocus;
        expect(calls).toEqual(["restore", "focus"]);

        takeFocus();
        yield* Fiber.join(handled);

        expect(calls).toEqual(["restore", "focus", "receive"]);
        expect(listeners.size).toBe(0);
      }),
  );

  it.effect(
    "handles the callback after the focus wait when the settings window takes no focus",
    () =>
      Effect.gen(function* () {
        const { win, calls, listeners } = settingsWindow(false);

        const handled = yield* receive({
          state: signingIn("state-1"),
          setting: shownSettings(win, {}),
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
    "handles the callback as before, with no focus, when a member of the settings cannot be read",
    () =>
      Effect.gen(function* () {
        const { win, calls } = settingsWindow(false);
        const setting = stubService<SettingsModal>("SettingsModal", {
          getPopoutWindow: () => win,
        });

        yield* receive({
          state: signingIn("state-1"),
          setting,
          onReceive: () => calls.push("receive"),
        });

        expect(calls).toEqual(["receive"]);
      }),
  );

  const unshown: {
    readonly when: string;
    readonly state: AccountState;
    readonly shown: ShownSettings;
    readonly startedInSettings: boolean;
    readonly mobile: boolean;
  }[] = [
    {
      when: "the vault is signed out",
      state: AccountState.SignedOut({
        notice: "none",
        revocationPending: false,
      }),
      shown: {},
      startedInSettings: true,
      mobile: false,
    },
    {
      when: "another attempt waits",
      state: signingIn("state-2"),
      shown: {},
      startedInSettings: true,
      mobile: false,
    },
    {
      when: "the Library View or the command started the attempt",
      state: signingIn("state-1"),
      shown: {},
      startedInSettings: false,
      mobile: false,
    },
    {
      when: "the settings are closed or open in a modal of the main window",
      state: signingIn("state-1"),
      shown: { getPopoutWindow: () => null },
      startedInSettings: true,
      mobile: false,
    },
    {
      when: "the settings show another tab",
      state: signingIn("state-1"),
      shown: { activeTab: tab("editor") },
      startedInSettings: true,
      mobile: false,
    },
    {
      when: "the app runs on Obsidian Mobile",
      state: signingIn("state-1"),
      shown: {},
      startedInSettings: true,
      mobile: true,
    },
  ];

  it.effect.each(unshown)(
    "leaves each window where it is when $when",
    ({ state, shown, startedInSettings, mobile }) =>
      Effect.gen(function* () {
        const { win, calls } = settingsWindow(false);

        yield* receive({
          state,
          setting: shownSettings(win, shown),
          startedInSettings,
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

describe("the account link", () => {
  const accountTab = stubService<SettingTab>("SettingTab", {
    id: "zotlit",
    settingItems: [
      {
        type: "group",
        id: ACCOUNT_GROUP_ID,
        items: [{ id: ACCOUNT_ROW_ID, name: m.settings_account_name() }],
      },
    ],
    getElementForDefinition: () => undefined,
  });

  const openAccount = (options: {
    readonly popout: Window | null;
    readonly calls: string[];
    readonly mobile?: boolean;
  }) => {
    const { calls } = options;
    const setting = stubService<SettingsModal>("SettingsModal", {
      getPopoutWindow: () => options.popout,
      open: () => {
        calls.push("open");
      },
      openTabById: (id) => {
        calls.push(`tab ${id}`);
        return accountTab;
      },
      navigateToSearchResult: ({ pagePath }) => {
        calls.push(`page ${pagePath.join("/")}`);
      },
      scrollToDefinition: (_tab, definition) => {
        calls.push(`row ${definition.id}`);
      },
      getCurrentPageEl: () => undefined,
    });
    return accountLink.handle({ action: "zotlit-auth" }).pipe(
      Effect.provide([
        layerTestObsidianEnv({ mobile: options.mobile ?? false }),
        Layer.succeed(
          PluginHost,
          stubService<PluginHost["Service"]>("PluginHost", {
            app: stubService<App>("App", { setting }),
            manifest: stubService<PluginManifest>("Manifest", {
              id: "zotlit",
            }),
          }),
        ),
      ]),
    );
  };

  const revealed = ["open", "tab zotlit", "page ", `row ${ACCOUNT_ROW_ID}`];

  it.effect(
    "opens the ZotLit settings at the account row, which offers the sign-in or shows the account",
    () =>
      Effect.gen(function* () {
        const calls: string[] = [];

        yield* openAccount({ popout: null, calls });

        expect(calls).toEqual(revealed);
      }),
  );

  it.effect(
    "brings a separate settings window to the front, restored, before it reveals the account row there",
    () =>
      Effect.gen(function* () {
        const { win, calls, listeners, takeFocus, waitsForFocus } =
          settingsWindow(true);

        const opened = yield* openAccount({ popout: win, calls }).pipe(
          Effect.forkChild,
        );
        yield* waitsForFocus;
        expect(calls).toEqual(["restore", "focus"]);

        takeFocus();
        yield* Fiber.join(opened);

        expect(calls).toEqual(["restore", "focus", ...revealed]);
        expect(listeners.size).toBe(0);
      }),
  );

  it.effect(
    "reveals the account row after the focus wait when the settings window takes no focus",
    () =>
      Effect.gen(function* () {
        const { win, calls } = settingsWindow(false);

        const opened = yield* openAccount({ popout: win, calls }).pipe(
          Effect.forkChild,
        );
        yield* TestClock.adjust(FOCUS_WAIT);
        yield* Fiber.join(opened);

        expect(calls).toEqual(["focus", ...revealed]);
      }),
  );

  it.effect("reveals the account row with no focus on Obsidian Mobile", () =>
    Effect.gen(function* () {
      const { win, calls } = settingsWindow(false);

      yield* openAccount({ popout: win, calls, mobile: true });

      expect(calls).toEqual(revealed);
    }),
  );
});
