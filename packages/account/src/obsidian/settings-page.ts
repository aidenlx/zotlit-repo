import type { AccountAction, AccountRow } from "#core/page-model.ts";
import { Effect } from "effect";
import type { SettingDefinitionGroup, SettingGroupItem } from "obsidian";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

import { SignInSurface } from "./sign-in-surface.ts";

import { Account } from "#core/account.ts";
import {
  ACCOUNT_GROUP_ID,
  ACCOUNT_ROW_ID,
  accountRows,
} from "#core/page-model.ts";

const run = (action: AccountAction, win: Window) =>
  Effect.flatMap(Account, (account) => {
    switch (action) {
      case "sign-in":
        return SignInSurface.use((surface) =>
          surface.start(win, "settings", "browser"),
        );
      case "continue":
        return SignInSurface.use((surface) => surface.resume(win, "settings"));
      case "use-code":
        return SignInSurface.use((surface) =>
          surface.start(win, "settings", "code"),
        );
      case "cancel":
        return account.cancelSignIn;
      case "refresh":
        return account.reload;
      case "manage-account":
        return account.openCloudPage("account");
      case "open-files":
        return account.openCloudPage("files");
      case "see-plans":
        return account.openCloudPage("billing");
      case "sign-out":
        return account.signOut;
    }
  });

export const readAccountAtShow = Effect.flatMap(
  Account,
  (account) => account.reload,
);

function rowItem(
  ctx: SettingTabContext,
  { id, name, desc, plan, status, warning, nextStep, actions }: AccountRow,
): SettingGroupItem<SettingsKey> {
  return {
    id,
    name,
    desc,
    render: (setting) => {
      ctx.whenShown(ACCOUNT_ROW_ID, readAccountAtShow);
      if (plan !== undefined) setting.descEl.createDiv({ text: plan });
      if (status !== undefined) setting.descEl.createDiv({ text: status });
      if (warning !== undefined)
        setting.descEl.createDiv({ cls: "mod-warning", text: warning });
      if (nextStep !== undefined) setting.descEl.createDiv({ text: nextStep });
      const press = (el: HTMLElement, kind: AccountAction) => {
        el.blur();
        void ctx.tab.run(run(kind, el.win), m.settings_failed_account());
      };
      for (const action of actions ?? []) {
        if (action.look === "icon") {
          setting.addExtraButton((button) => {
            button
              .setIcon(action.icon)
              .setTooltip(action.label)
              .setDisabled(action.disabled === true)
              .onClick(() => press(button.extraSettingsEl, action.kind));
          });
          continue;
        }
        setting.addButton((button) => {
          button
            .setButtonText(action.label)
            .onClick(() => press(button.buttonEl, action.kind));
          if (action.look === "cta") button.setCta();
          if (action.look === "destructive") button.setClass("mod-destructive");
        });
      }
    },
  };
}

export function accountGroup(
  ctx: SettingTabContext,
): SettingDefinitionGroup<SettingsKey> {
  const state = ctx.tab.sync(
    Effect.flatMap(Account, (account) => account.state),
  );
  return {
    type: "group",
    id: ACCOUNT_GROUP_ID,
    items: accountRows(state).map((row) => rowItem(ctx, row)),
  };
}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    Account: Account;
    SignInSurface: SignInSurface;
  }
}
