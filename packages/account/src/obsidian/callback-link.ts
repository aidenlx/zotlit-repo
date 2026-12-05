import { Duration, Effect, Option } from "effect";
import type { App } from "obsidian";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { protocolHandler } from "@zotlit/plugin-shell/obsidian/feature.ts";

import { accountPageId } from "./settings-page.ts";

import { Account } from "#core/account.ts";
import { authCallbackAction, signedOutAction } from "#core/callback-action.ts";
import { CallbackOutcome } from "#core/state.ts";

interface ElectronWindow {
  isMinimized(): boolean;
  restore(): void;
  focus(): void;
}

export const FOCUS_WAIT = Duration.millis(500);

const focusAccountPageWindow = (app: App, tabId: string) =>
  Effect.gen(function* () {
    const { setting } = app;
    const win = setting.getPopoutWindow();
    const page = setting.pageStack.at(-1)?.page.pagePath;
    if (
      !win ||
      setting.activeTab?.id !== tabId ||
      page?.length !== 1 ||
      page[0] !== accountPageId
    )
      return;
    const { electronWindow } = win as Window & {
      electronWindow: ElectronWindow;
    };
    yield* Effect.callback<void>((resume) => {
      const focused = () => resume(Effect.void);
      win.addEventListener("focus", focused, { once: true });
      if (electronWindow.isMinimized()) electronWindow.restore();
      electronWindow.focus();
      return Effect.sync(() => win.removeEventListener("focus", focused));
    }).pipe(Effect.timeoutOption(FOCUS_WAIT));
  }).pipe(
    Effect.catchDefect((error) =>
      Effect.logWarning("Could not bring the Account page to the front").pipe(
        Effect.annotateLogs({ error }),
        withLogCategory("account"),
      ),
    ),
  );

export const authCallbackLink = protocolHandler(authCallbackAction, (data) =>
  Effect.gen(function* () {
    const account = yield* Account;
    const notifier = yield* Notifier;
    const { platform } = yield* ObsidianEnv;
    const state = yield* account.state;
    if (
      platform.isDesktopApp &&
      state._tag === "SigningIn" &&
      state.attempt.id === data.state
    ) {
      const { app, manifest } = yield* PluginHost;
      yield* focusAccountPageWindow(app, manifest.id);
    }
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

export const signedOutLink = protocolHandler(signedOutAction, (data) =>
  Effect.flatMap(Account, (account) => account.receiveSignedOut(data.state)),
);
