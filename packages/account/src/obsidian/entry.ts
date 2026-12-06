import type { AccountMenuAction } from "#core/sign-in-model.ts";
import type { AccountState } from "#core/state.ts";
import { Effect, Layer, Option, Stream } from "effect";

import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import type { AccountEntryState } from "@zotlit/obsidian-kit/account-entry.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";

import { showAccountMenu } from "./account-menu.ts";
import { SignInSurface } from "./sign-in-surface.ts";

import { Account } from "#core/account.ts";
import { accountMenu } from "#core/sign-in-model.ts";

export function entryState(state: AccountState): AccountEntryState {
  if (state._tag === "SignedOut") return { kind: "signed-out" };
  if (state._tag === "SigningIn") return { kind: "signing-in" };
  if (state.account._tag !== "Read")
    return { kind: "signed-in", identity: null };
  const { name, email } = state.account.me.account;
  return { kind: "signed-in", identity: { name, email } };
}

export const layerAccountEntry: Layer.Layer<
  AccountEntry,
  never,
  Account | SignInSurface
> = Layer.effect(
  AccountEntry,
  Effect.gen(function* () {
    const account = yield* Account;
    const surface = yield* SignInSurface;
    const bridge = yield* scopedBridge;
    const menuAction = (action: AccountMenuAction) => {
      switch (action) {
        case "refresh":
          return account.reload;
        case "manage-account":
          return account.openCloudPage("account");
        case "sign-out":
          return account.signOut;
      }
    };
    return AccountEntry.of(
      Option.some({
        changes: Stream.map(account.changes, (state) => entryState(state)),
        activate: (anchor) =>
          Effect.gen(function* () {
            const state = yield* account.state;
            const menu = accountMenu(state);
            if (menu === undefined) return yield* surface.start(anchor.win);
            showAccountMenu(anchor, menu, (action) => {
              bridge.runSync(surface.run(menuAction(action)));
            });
          }),
      }),
    );
  }),
);

export const layerNoAccountEntry: Layer.Layer<AccountEntry> = Layer.succeed(
  AccountEntry,
  AccountEntry.of(Option.none()),
);
