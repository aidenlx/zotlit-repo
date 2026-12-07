import type { AccountState } from "#core/state.ts";
import { Effect, Layer, Option, Stream } from "effect";

import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import type { AccountEntryState } from "@zotlit/obsidian-kit/account-entry.ts";
import { revealSetting } from "@zotlit/obsidian-kit/open-settings.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";

import { SignInSurface } from "./sign-in-surface.ts";

import { Account } from "#core/account.ts";
import { ACCOUNT_ROW_ID } from "#core/page-model.ts";
import { entryAction } from "#core/sign-in-model.ts";
import { lastReadOf } from "#core/state.ts";

export function entryState(state: AccountState): AccountEntryState {
  if (state._tag === "SignedOut") return { kind: "signed-out" };
  if (state._tag === "SigningIn") return { kind: "signing-in" };
  const last = lastReadOf(state.account);
  if (Option.isNone(last)) return { kind: "signed-in", identity: null };
  const { name, email } = last.value.account;
  return { kind: "signed-in", identity: { name, email } };
}

export const layerAccountEntry: Layer.Layer<
  AccountEntry,
  never,
  Account | SignInSurface | PluginHost
> = Layer.effect(
  AccountEntry,
  Effect.gen(function* () {
    const account = yield* Account;
    const surface = yield* SignInSurface;
    const { app, manifest } = yield* PluginHost;
    return AccountEntry.of(
      Option.some({
        changes: Stream.map(account.changes, (state) => entryState(state)),
        activate: (anchor) =>
          Effect.gen(function* () {
            const state = yield* account.state;
            if (entryAction(state) === "sign-in")
              return yield* surface.start(anchor.win, "elsewhere", "browser");
            revealSetting(app, manifest.id, ACCOUNT_ROW_ID);
          }),
      }),
    );
  }),
);

export const layerNoAccountEntry: Layer.Layer<AccountEntry> = Layer.succeed(
  AccountEntry,
  AccountEntry.of(Option.none()),
);
