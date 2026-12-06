import { Context, Effect, Layer, Option, Schema, Stream } from "effect";

import { openModalIn } from "@zotlit/obsidian-kit/effect-modal.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { SignInDialog } from "./sign-in-dialog.ts";

import { Account } from "#core/account.ts";
import { attemptEndNotice, signInView } from "#core/sign-in-model.ts";

class ClipboardWriteFailed extends Schema.TaggedError<
  ClipboardWriteFailed,
  { readonly brand: unique symbol }
>()("ClipboardWriteFailed", {}) {}

export class SignInSurface extends Context.Service<
  SignInSurface,
  {
    start(win: Window): Effect.Effect<void>;
    readonly window: Effect.Effect<Option.Option<Window>>;
    run<A, E>(effect: Effect.Effect<A, E>): Effect.Effect<void>;
  }
>()("zotlit/account/SignInSurface") {}

export const layerSignInSurface: Layer.Layer<
  SignInSurface,
  never,
  Account | Notifier | PluginHost
> = Layer.effect(
  SignInSurface,
  Effect.gen(function* () {
    const account = yield* Account;
    const notifier = yield* Notifier;
    const { app } = yield* PluginHost;
    const bridge = yield* scopedBridge;
    let current = yield* account.state;
    let shown: { readonly dialog: SignInDialog; readonly win: Window } | null =
      null;

    const fire = <A, E>(effect: Effect.Effect<A, E>) =>
      bridge.runAndForget(
        effect.pipe(
          Effect.catch(() => notifier.show(m.settings_failed_account())),
        ),
      );
    const run = <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.sync(() => fire(effect));
    const close = () => shown?.dialog.close();
    const actions = {
      signIn: () => fire(account.signIn),
      useCode: () => fire(account.signInWithCode),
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
          }).pipe(Effect.andThen(notifier.show(copied))),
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
        const notice = attemptEndNotice(current, state, shown !== null);
        current = state;
        if (state._tag === "SignedIn") close();
        else shown?.dialog.draw(signInView(state));
        if (notice !== undefined) yield* notifier.show(notice);
      }),
    ).pipe(Effect.forkScoped);
    yield* Effect.addFinalizer(() => Effect.sync(close));

    return SignInSurface.of({
      start: Effect.fn("SignInSurface.start")(function* (win: Window) {
        const state = yield* account.state;
        if (state._tag === "SignedIn") return;
        open(win);
        if (state._tag === "SignedOut") yield* run(account.signIn);
      }),
      window: Effect.sync(() => Option.fromNullishOr(shown?.win)),
      run,
    });
  }),
);
