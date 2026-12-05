import type { AccountAction, AccountRow } from "#core/page-model.ts";
import { Effect } from "effect";
import type { SettingDefinitionPage, SettingGroupItem } from "obsidian";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

import { Account } from "#core/account.ts";
import { accountRows, revocationNotice } from "#core/page-model.ts";

const told = (change: Effect.Effect<void, never, Account>) =>
  Effect.gen(function* () {
    yield* change;
    const account = yield* Account;
    const notifier = yield* Notifier;
    const state = yield* account.state;
    const text = revocationNotice(state);
    if (text !== undefined) yield* notifier.show(text);
  });

const run = (action: AccountAction) =>
  Effect.flatMap(Account, (account) => {
    switch (action) {
      case "sign-in":
        return account.signIn;
      case "sign-in-code":
        return account.signInWithCode;
      case "cancel":
        return account.cancelSignIn;
      case "refresh":
        return account.reload;
      case "sign-out":
        return told(account.signOut);
      case "retry-revocation":
        return told(account.retryRevocation);
    }
  });

function rowItem(
  ctx: SettingTabContext,
  { id, name, desc, warning, action }: AccountRow,
): SettingGroupItem<SettingsKey> {
  return {
    id,
    name,
    desc,
    render: (setting) => {
      if (warning !== undefined)
        setting.descEl.createDiv({ cls: "mod-warning", text: warning });
      if (action === undefined) return;
      setting.addButton((button) => {
        button.setButtonText(action.label).onClick(() => {
          button.buttonEl.blur();
          void ctx.tab.run(run(action.kind), m.settings_failed_account());
        });
        if (action.primary) button.setCta();
      });
    },
  };
}

export function accountPage(
  ctx: SettingTabContext,
): SettingDefinitionPage<SettingsKey> {
  const state = ctx.tab.sync(
    Effect.flatMap(Account, (account) => account.state),
  );
  return {
    type: "page",
    id: "settings_page_account",
    name: m.settings_page_account(),
    desc: m.settings_page_account_desc(),
    items: accountRows(state).map((row) => rowItem(ctx, row)),
  };
}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    Account: Account;
  }
}
