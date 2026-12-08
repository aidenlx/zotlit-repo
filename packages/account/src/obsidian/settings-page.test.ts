import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import type { SettingGroup, SettingGroupItem } from "obsidian";
import { Setting } from "obsidian";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

import { accountGroup, readAccountAtShow } from "./settings-page.ts";

import { Account } from "#core/account.ts";
import { ACCOUNT_ROW_ID } from "#core/page-model.ts";
import { AccountState } from "#core/state.ts";

const SIGNED_OUT = AccountState.SignedOut({
  notice: "none",
  revocationPending: false,
});

it.effect("reads the account each time the settings show the Account row", () =>
  Effect.gen(function* () {
    let reloads = 0;
    const shown: [string, unknown][] = [];
    const ctx = stubService<SettingTabContext>("SettingTabContext", {
      tab: stubService<SettingTabContext["tab"]>("SettingTab", {
        sync: (() => SIGNED_OUT) as SettingTabContext["tab"]["sync"],
      }),
      whenShown: (key, effect) => void shown.push([key, effect]),
    });

    const [row] = accountGroup(ctx).items as SettingGroupItem[];
    if (row !== undefined && "render" in row)
      row.render?.(
        new Setting(stubService<HTMLElement>("HTMLElement", {})),
        stubService<SettingGroup>("SettingGroup", {}),
      );
    yield* readAccountAtShow.pipe(
      Effect.provide(
        Layer.mock(Account)({
          reload: Effect.sync(() => {
            reloads += 1;
          }),
          api: stubService<Account["Service"]["api"]>("Account.api", {}),
        }),
      ),
    );

    assert.deepStrictEqual(shown, [[ACCOUNT_ROW_ID, readAccountAtShow]]);
    assert.strictEqual(reloads, 1);
  }),
);
