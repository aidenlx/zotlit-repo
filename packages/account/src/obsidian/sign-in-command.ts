import { Effect, Layer } from "effect";

import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { SignInSurface } from "./sign-in-surface.ts";

import { Account } from "#core/account.ts";

export const layerSignInCommand: Layer.Layer<
  never,
  never,
  Account | SignInSurface | PluginHost
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const account = yield* Account;
    const surface = yield* SignInSurface;
    const host = yield* PluginHost;
    const bridge = yield* scopedBridge;
    yield* host.addCommand({
      id: "sign-in",
      name: m.command_account_sign_in_name(),
      checkCallback: (checking) => {
        if (bridge.runSync(account.state)._tag === "SignedIn") return false;
        if (!checking)
          bridge.runSync(surface.start(activeWindow, "elsewhere", "browser"));
        return true;
      },
    });
  }),
);
