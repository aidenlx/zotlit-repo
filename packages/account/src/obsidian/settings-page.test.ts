import { assert, it } from "@effect/vitest";
import { Context, DateTime, Effect, Layer } from "effect";
import type { SettingGroup, SettingGroupItem } from "obsidian";
import { Setting } from "obsidian";

import { AccountId } from "@zotlit/cloud-contract";
import {
  ButtonComponent,
  Setting as MockSetting,
  obsidianSetting,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import type { SettingTabEnv } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";

import { accountGroup, readAccountAtShow } from "./settings-page.ts";
import { SignInSurface } from "./sign-in-surface.ts";

import { Account } from "#core/account.ts";
import { cloudPageUrl } from "#core/cloud.ts";
import { ACCOUNT_ROW_ID, STORAGE_ROW_ID } from "#core/page-model.ts";
import { AccountRead, AccountState, Warning } from "#core/state.ts";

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

it.effect(
  "opens the files page of the account site from Manage files in the storage row",
  () =>
    Effect.gen(function* () {
      const opened: string[] = [];
      const cloud = {
        accountOrigin: "https://account.test",
        apiOrigin: "https://api.test",
        apiAudience: "https://api.test/",
        issuer: "https://account.test/api/auth",
      };
      const services = Context.make(
        Account,
        stubService<Account["Service"]>("Account", {
          openCloudPage: (page) =>
            Effect.sync(() => void opened.push(cloudPageUrl(cloud, page))),
        }),
      ).pipe(
        Context.add(
          SignInSurface,
          stubService<SignInSurface["Service"]>("SignInSurface", {}),
        ),
      ) as Context.Context<SettingTabEnv>;
      const runs: Promise<void>[] = [];
      const ctx = stubService<SettingTabContext>("SettingTabContext", {
        tab: stubService<SettingTabContext["tab"]>("SettingTab", {
          sync: (() =>
            AccountState.SignedIn({
              account: AccountRead.Read({
                me: {
                  object: "account",
                  id: AccountId.make("account-1"),
                  email: "ada@example.edu",
                  name: "Ada",
                  plan_ends_at: DateTime.toDateUtc(
                    DateTime.makeUnsafe("2099-06-15T12:00:00Z"),
                  ),
                  storage: { used_bytes: 2_400, quota_bytes: 25_000_000_000 },
                },
                warning: Warning.None(),
              }),
            })) as SettingTabContext["tab"]["sync"],
          run: (effect) => {
            const done = Effect.runPromiseWith(services)(Effect.ignore(effect));
            runs.push(done);
            return done;
          },
        }),
        whenShown: () => undefined,
      });
      const row = (accountGroup(ctx).items as SettingGroupItem[]).find(
        (item) => "id" in item && item.id === STORAGE_ROW_ID,
      );
      const setting = new MockSetting(
        stubService<HTMLElement>("HTMLElement", {}),
      );
      if (row !== undefined && "render" in row)
        row.render?.(
          obsidianSetting(setting),
          stubService<SettingGroup>("SettingGroup", {}),
        );
      const manageFiles = setting.components.find(
        (control): control is ButtonComponent =>
          control instanceof ButtonComponent &&
          control.text === m.settings_account_storage_files_action(),
      );
      if (manageFiles)
        manageFiles.buttonEl = stubService<HTMLElement>("HTMLElement", {
          blur: () => undefined,
          win: stubService<Window>("Window", {}),
        });
      manageFiles?.click();
      yield* Effect.forEach(runs, (done) => Effect.promise(() => done), {
        concurrency: 1,
        discard: true,
      });

      assert.deepStrictEqual(opened, ["https://account.test/files"]);
    }),
);
