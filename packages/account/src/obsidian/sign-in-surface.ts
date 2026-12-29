import { Context, Effect, Layer, Schema, Stream } from "effect";

import { openModalIn } from "@zotlit/obsidian-kit/effect-modal.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import {
  revealSetting,
  showsSettingsTab,
} from "@zotlit/obsidian-kit/open-settings.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { ACCOUNT_ROW_ID, sessionEndText } from "./page-model.ts";
import { SignInDialog } from "./sign-in-dialog.ts";
import {
  attemptEndNotice,
  closesDialog,
  revealsAccountRow,
  signInView,
  startEndNotice,
} from "./sign-in-model.ts";

import { Account } from "#core/account.ts";

class ClipboardWriteFailed extends Schema.TaggedError<
  ClipboardWriteFailed,
  { readonly brand: unique symbol }
>()("ClipboardWriteFailed", {}) {}

export type SignInOrigin = "settings" | "elsewhere";

export class SignInSurface extends Context.Service<
  SignInSurface,
  {
    start(
      win: Window,
      origin: SignInOrigin,
      via: "browser" | "code",
    ): Effect.Effect<void>;
    resume(win: Window, origin: SignInOrigin): Effect.Effect<void>;
    readonly startedInSettings: Effect.Effect<boolean>;
  }
>()("zotlit/account/SignInSurface") {}

export const layerSignInSurface: Layer.Layer<
  SignInSurface,
  never,
  Account | Notifier | ObsidianEnv | PluginHost
> = Layer.effect(
  SignInSurface,
  Effect.gen(function* () {
    const account = yield* Account;
    const notifier = yield* Notifier;
    const { app, manifest } = yield* PluginHost;
    const { platform } = yield* ObsidianEnv;
    const bridge = yield* scopedBridge;
    let current = yield* account.state;
    let shown: { readonly dialog: SignInDialog; readonly win: Window } | null =
      null;
    let origin: SignInOrigin = "elsewhere";
    let hideEnd: Effect.Effect<void> = Effect.void;

    const fire = <A, E>(effect: Effect.Effect<A, E>) =>
      bridge.runAndForget(
        effect.pipe(
          Effect.catch(() => notifier.show(m.settings_failed_account())),
        ),
      );
    const run = <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.sync(() => fire(effect));
    const begin = <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.gen(function* () {
        const before = yield* account.state;
        yield* effect;
        const after = yield* account.state;
        const notice = startEndNotice(before, after);
        if (notice !== undefined) yield* notifier.show(notice);
      });
    const close = () => shown?.dialog.close();
    const actions = {
      signIn: () => fire(begin(account.signIn)),
      useCode: () => fire(begin(account.signInWithCode)),
      cancel: () => {
        close();
        fire(account.cancelSignIn);
      },
      openCodePage: () => fire(account.openCodePage),
      copy: (win: Window, text: string, copied: string) =>
        fire(
          Effect.tryPromise({
            try: () => win.navigator.clipboard.writeText(text),
            catch: () => ClipboardWriteFailed.make({}),
          }).pipe(
            Effect.andThen(notifier.show(copied)),
            Effect.catchTag("ClipboardWriteFailed", () =>
              notifier.show(m.account_sign_in_code_copy_refused()),
            ),
          ),
        ),
    };

    const open = (win: Window) => {
      if (shown?.win === win) return;
      close();
      const next = new SignInDialog(app, actions);
      next.setCloseCallback(() => {
        if (shown?.dialog === next) shown = null;
      });
      shown = { dialog: next, win };
      openModalIn(next, win);
      next.draw(signInView(current));
    };

    yield* Stream.runForEach(account.changes, (state) =>
      Effect.gen(function* () {
        const notice = attemptEndNotice(current, state);
        const reveal =
          revealsAccountRow(current, state, {
            startedInSettings: origin === "settings",
            desktop: platform.isDesktopApp,
          }) && showsSettingsTab(app, manifest.id);
        const closes = closesDialog(current, state);
        current = state;
        if (closes) close();
        else shown?.dialog.draw(signInView(state));
        if (reveal) revealSetting(app, manifest.id, ACCOUNT_ROW_ID);
        if (notice !== undefined) yield* notifier.show(notice);
        if (state._tag === "SignedIn") yield* hideEnd;
      }),
    ).pipe(Effect.forkScoped);
    yield* Effect.addFinalizer(() => Effect.sync(close));

    const start = Effect.fn("SignInSurface.start")(function* (
      win: Window,
      from: SignInOrigin,
      via: "browser" | "code",
    ) {
      const state = yield* account.state;
      if (state._tag === "SignedIn") return;
      origin = from;
      open(win);
      if (via === "code") yield* run(begin(account.signInWithCode));
      else if (state._tag === "SignedOut") yield* run(begin(account.signIn));
    });

    yield* Effect.gen(function* () {
      const end = yield* account.nextSessionEnd;
      const { hide } = yield* notifier.show(
        {
          title: sessionEndText(end),
          actions: [
            {
              label: m.settings_account_sign_in_action(),
              run: () => fire(start(activeWindow, "elsewhere", "browser")),
            },
            {
              label: m.settings_account_manage_action(),
              run: () => fire(account.openCloudPage("account")),
            },
          ],
        },
        { duration: 0 },
      );
      hideEnd = hide;
    }).pipe(Effect.forever, Effect.forkScoped);

    return SignInSurface.of({
      start,
      resume: Effect.fn("SignInSurface.resume")(function* (
        win: Window,
        from: SignInOrigin,
      ) {
        const state = yield* account.state;
        if (state._tag !== "SigningIn") return;
        origin = from;
        open(win);
        yield* run(begin(account.continueSignIn));
      }),
      startedInSettings: Effect.sync(() => origin === "settings"),
    });
  }),
);
