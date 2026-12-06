import type {
  AccountAction,
  AccountRow,
  AccountShortcut,
} from "#core/page-model.ts";
import { Effect } from "effect";
import type { SettingDefinitionPage, SettingGroupItem } from "obsidian";
import { ButtonComponent } from "obsidian";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

import { Account } from "#core/account.ts";
import { accountRows } from "#core/page-model.ts";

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
      case "manage-account":
        return account.openCloudPage("account");
      case "manage-plan":
        return account.openCloudPage("billing");
      case "sign-out":
        return account.signOut;
    }
  });

function runShortcut(ctx: SettingTabContext, shortcut: AccountShortcut) {
  if (shortcut.kind === "open-code-page") {
    void ctx.tab.run(
      Account.use((account) => account.openCodePage),
      m.settings_failed_account(),
    );
    return;
  }
  const written = navigator.clipboard.writeText(shortcut.text);
  void ctx.tab.run(
    Effect.promise(() => written).pipe(
      Effect.andThen(
        Notifier.use((notifier) => notifier.show(shortcut.copied)),
      ),
    ),
    m.settings_failed_account(),
  );
}

function rowItem(
  ctx: SettingTabContext,
  { id, name, desc, warning, code, shortcuts, actions }: AccountRow,
): SettingGroupItem<SettingsKey> {
  return {
    id,
    name,
    desc,
    render: (setting) => {
      if (warning !== undefined)
        setting.descEl.createDiv({ cls: "mod-warning", text: warning });
      if (code !== undefined)
        setting.infoEl.createDiv({
          cls: cn(
            "zt:mt-2 zt:font-mono zt:text-xl zt:tracking-widest zt:select-text zt:text-foreground",
          ),
          text: code,
        });
      if (shortcuts !== undefined) {
        const bar = setting.infoEl.createDiv({
          cls: cn("zt:mt-2 zt:flex zt:flex-wrap zt:gap-2"),
        });
        for (const shortcut of shortcuts) {
          const button = new ButtonComponent(bar)
            .setButtonText(shortcut.label)
            .onClick(() => runShortcut(ctx, shortcut));
          if (shortcut.kind === "open-code-page" && shortcut.primary)
            button.setCta();
        }
      }
      for (const action of actions ?? [])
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

export const accountPageId = "settings_page_account";

export function accountPage(
  ctx: SettingTabContext,
): SettingDefinitionPage<SettingsKey> {
  const state = ctx.tab.sync(
    Effect.flatMap(Account, (account) => account.state),
  );
  return {
    type: "page",
    id: accountPageId,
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
