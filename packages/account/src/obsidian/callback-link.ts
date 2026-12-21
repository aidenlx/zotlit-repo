import { Duration, Effect, Redacted } from "effect";
import type { App } from "obsidian";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import {
  revealSetting,
  showsSettingsTab,
} from "@zotlit/obsidian-kit/open-settings.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { protocolHandler } from "@zotlit/plugin-shell/obsidian/feature.ts";

import { SignInSurface } from "./sign-in-surface.ts";

import { Account } from "#core/account.ts";
import {
  accountAction,
  authCallbackAction,
  signedOutAction,
} from "#core/callback-action.ts";
import { ACCOUNT_ROW_ID } from "#core/page-model.ts";
import { callbackNotice } from "#core/sign-in-model.ts";

interface ElectronWindow {
  isMinimized(): boolean;
  restore(): void;
  focus(): void;
}

export const FOCUS_WAIT = Duration.millis(500);

/** Detached Settings is a desktop window of its own, so it takes the focus directly. */
const focusSettingsWindow = (app: App, tabId?: string) =>
  Effect.gen(function* () {
    const { setting } = app;
    const win = setting.getPopoutWindow();
    if (!win || (tabId !== undefined && !showsSettingsTab(app, tabId))) return;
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
      Effect.logWarning("Could not bring the settings to the front").pipe(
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
      state.attempt.id === data.state &&
      (yield* SignInSurface.use((surface) => surface.startedInSettings))
    ) {
      const { app, manifest } = yield* PluginHost;
      yield* focusSettingsWindow(app, manifest.id);
    }
    const outcome = yield* account.receiveCallback({
      state: data.state,
      code: data.code === undefined ? undefined : Redacted.make(data.code),
      error: data.error,
      iss: data.iss,
    });
    const current = yield* account.state;
    const notice = callbackNotice(outcome, current);
    if (notice !== undefined) yield* notifier.show(notice());
    return outcome;
  }),
);

export const signedOutLink = protocolHandler(signedOutAction, (data) =>
  Effect.flatMap(Account, (account) => account.receiveSignedOut(data.state)),
);

export const accountLink = protocolHandler(accountAction, () =>
  Effect.gen(function* () {
    const { app, manifest } = yield* PluginHost;
    const { platform } = yield* ObsidianEnv;
    if (platform.isDesktopApp) yield* focusSettingsWindow(app);
    revealSetting(app, manifest.id, ACCOUNT_ROW_ID);
  }),
);
