import { assert, it } from "@effect/vitest";
import {
  Clock,
  DateTime,
  Effect,
  Layer,
  Option,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";
import { TestClock } from "effect/testing";
import type {
  App,
  Plugin,
  PluginManifest,
  SettingDefinitionItem,
  SettingGroup,
  SettingGroupItem,
} from "obsidian";
import { Setting } from "obsidian";
import { describe, vi } from "vitest";

import { AccountId } from "@zotlit/cloud-contract";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { layerBuiltGraph } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { unimplementedPlatformTabServices } from "@zotlit/plugin-services/__fixtures__/setting-tab-services.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { PackGate } from "@zotlit/plugin-shell/obsidian/pack-gate.ts";
import { layerSettingTab } from "@zotlit/plugin-shell/obsidian/setting-tab/layer.ts";

import { layerCloudFiles } from "./cloud-files.ts";
import { accountOn } from "./feature.ts";
import {
  ACCOUNT_GROUP_ID,
  ACCOUNT_ROW_ID,
  identityText,
  planText,
} from "./page-model.ts";
import { accountGroup, readAccountAtShow } from "./settings-page.ts";
import { SignInSurface } from "./sign-in-surface.ts";

import { Account } from "#core/account.ts";
import { SignOutState } from "#core/sign-out.ts";
import {
  AccountEvent,
  accountStateOf,
  AccountRead,
  AccountState,
  RowState,
  transition,
  Warning,
} from "#core/state.ts";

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

const ADA = {
  object: "account",
  id: AccountId.make("account-1"),
  email: "ada@example.edu",
  name: "Ada",
  plan_ends_at: DateTime.toDateUtc(DateTime.makeUnsafe("2099-06-15T12:00:00Z")),
  storage: { used_bytes: 0, quota_bytes: 25_000_000_000 },
} as const;
const SESSION = "session-1";

const LOADING = [
  m.settings_account_loading_desc(),
  `[${m.settings_account_sign_out_action()}]`,
];
const CHECK_AGAIN = [
  `[${m.settings_account_refresh_action()}]`,
  `[${m.settings_account_manage_action()}]`,
  `[${m.settings_account_sign_out_action()}]`,
];
const SHOWN = [identityText(ADA), planText(ADA), ...CHECK_AGAIN];
const NO_CONNECTION = [
  m.settings_account_session_desc(),
  m.settings_account_load_failed_connection(),
  ...CHECK_AGAIN,
];

const signedIn = (account: AccountRead) =>
  RowState.SignedIn({ session: SESSION, account });

function accountRowOf(definitions: readonly SettingDefinitionItem[]) {
  const group = definitions.find(
    (item) => "id" in item && item.id === ACCOUNT_GROUP_ID,
  );
  const row =
    group !== undefined && "items" in group
      ? group.items?.find((item) => "id" in item && item.id === ACCOUNT_ROW_ID)
      : undefined;
  if (row === undefined || !("render" in row) || row.render === undefined)
    return [];
  const shown = [typeof row.desc === "string" ? row.desc : ""];
  const label = (text: string) => void shown.push(`[${text}]`);
  const control = () => {
    const button = {
      setIcon: () => button,
      setTooltip: (text: string) => (label(text), button),
      setButtonText: (text: string) => (label(text), button),
      setDisabled: () => button,
      setCta: () => button,
      setClass: () => button,
      onClick: () => button,
    };
    return button;
  };
  const setting: Setting = stubService<Setting>("Setting", {
    descEl: stubService<HTMLElement>("HTMLElement", {
      createDiv: (info) => {
        shown.push(
          typeof info === "object" && typeof info.text === "string"
            ? info.text
            : "",
        );
        return stubService<HTMLDivElement>("HTMLDivElement", {});
      },
    }),
    addButton: (build) => {
      build(control() as never);
      return setting;
    },
    addExtraButton: (build) => {
      build(control() as never);
      return setting;
    },
  });
  row.render(setting, stubService<SettingGroup>("SettingGroup", {}));
  return shown;
}

const SETTLE = "50 millis";

const settingTabOver = Effect.fnUntraced(function* (
  start: RowState,
  whileAdded?: AccountEvent,
) {
  const clock = yield* Clock.Clock;
  const sleeps = yield* SubscriptionRef.make(0);
  const sleep = clock.sleep.bind(clock);
  vi.spyOn(clock, "sleep").mockImplementation((duration) =>
    Effect.andThen(
      SubscriptionRef.update(sleeps, (count) => count + 1),
      sleep(duration),
    ),
  );
  const row = yield* SubscriptionRef.make(start);
  const viewOf = (current: RowState) =>
    accountStateOf(current, SignOutState.None());
  const send = (event: AccountEvent) =>
    SubscriptionRef.update(row, (current) =>
      Option.getOrElse(transition(current, event), () => current),
    );
  const rebuilt = yield* Queue.unbounded<void>();
  const context = yield* Effect.context<never>();
  const runSync = Effect.runSyncWith(context);
  let tab: { hide(): void } | undefined;
  let definitions: readonly SettingDefinitionItem[] = [];
  const plugin = stubService<Plugin>("Plugin", {
    app: stubService<App>("App", {}),
    manifest: stubService<PluginManifest>("PluginManifest", {}),
  });
  yield* Layer.build(
    layerSettingTab([accountOn("beta", { cloudFiles: layerCloudFiles })], {
      top: ["account"],
      pages: [],
    }).pipe(
      Layer.provide(testNotifier().layer),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(PackGate, {}),
          unimplementedPlatformTabServices,
          layerBuiltGraph,
          Layer.succeed(
            PluginHost,
            stubService<PluginHost["Service"]>("PluginHost", {
              version: "2.3.0",
              addSettingTab: (build) =>
                Effect.sync(() => {
                  const added = build(plugin);
                  added.update = () => {
                    definitions = added.getSettingDefinitions();
                    Queue.offerUnsafe(rebuilt, undefined);
                  };
                  added.update();
                  if (whileAdded !== undefined) runSync(send(whileAdded));
                  tab = added;
                  return added;
                }),
            }),
          ),
          Layer.mock(Account)({
            state: Effect.map(SubscriptionRef.get(row), (current) =>
              viewOf(current),
            ),
            changes: Stream.map(SubscriptionRef.changes(row), (current) =>
              viewOf(current),
            ),
            reload: send(AccountEvent.YouCheckAgain()),
            api: stubService<Account["Service"]["api"]>("Account.api", {}),
          }),
          Layer.mock(SignInSurface)({}),
        ),
      ),
    ),
  );
  yield* Queue.take(rebuilt);
  const armedAfter = (count: number) =>
    SubscriptionRef.changes(sleeps).pipe(
      Stream.filter((armed) => armed > count),
      Stream.take(1),
      Stream.runDrain,
    );
  const shownAfter = <A>(step: Effect.Effect<A>) =>
    Effect.gen(function* () {
      const count = yield* SubscriptionRef.get(sleeps);
      yield* step;
      const armed = yield* TestClock.withLive(
        Effect.timeoutOption(armedAfter(count), "1 second"),
      );
      if (Option.isNone(armed)) return accountRowOf(definitions);
      yield* TestClock.adjust(SETTLE);
      yield* Queue.take(rebuilt);
      return accountRowOf(definitions);
    });
  return {
    shownAfter,
    send,
    open: Effect.sync(() => accountRowOf(definitions)),
    close: Effect.sync(() => tab?.hide()),
  };
});

describe("the Account row of the setting tab follows the account", () => {
  it.effect(
    "shows the outcome of the first read when the read ends before the tab listens to the account",
    () =>
      Effect.gen(function* () {
        const tab = yield* settingTabOver(
          signedIn(AccountRead.Loading({ last: Option.none() })),
        );

        const shown = yield* tab.shownAfter(
          tab.send(
            AccountEvent.AccountLoadFailed({
              session: SESSION,
              warning: Warning.Connection(),
            }),
          ),
        );

        assert.deepStrictEqual(shown, NO_CONNECTION);
      }),
  );

  it.effect(
    "shows the outcome of a read that ends while the tab is added, after the tab read the account",
    () =>
      Effect.gen(function* () {
        const tab = yield* settingTabOver(
          signedIn(AccountRead.Loading({ last: Option.none() })),
          AccountEvent.AccountLoadFailed({
            session: SESSION,
            warning: Warning.Connection(),
          }),
        );

        const shown = yield* tab.shownAfter(Effect.void);

        assert.deepStrictEqual(shown, NO_CONNECTION);
      }),
  );

  it.effect(
    "shows the account when the first read ends while the open settings show that it loads",
    () =>
      Effect.gen(function* () {
        const tab = yield* settingTabOver(
          signedIn(AccountRead.Loading({ last: Option.none() })),
        );
        const opened = yield* tab.open;

        const shown = yield* tab.shownAfter(
          tab.send(AccountEvent.AccountLoaded({ session: SESSION, me: ADA })),
        );

        assert.deepStrictEqual(opened, LOADING);
        assert.deepStrictEqual(shown, SHOWN);
      }),
  );

  it.effect(
    "shows one state at a time when the settings open twice fast while Check again reads the account, then the account",
    () =>
      Effect.gen(function* () {
        const tab = yield* settingTabOver(
          signedIn(AccountRead.Read({ me: ADA, warning: Warning.None() })),
        );

        const reading = yield* tab.shownAfter(
          Effect.andThen(tab.open, tab.close).pipe(Effect.andThen(tab.open)),
        );
        const shown = yield* tab.shownAfter(
          tab.send(AccountEvent.AccountLoaded({ session: SESSION, me: ADA })),
        );

        assert.deepStrictEqual(reading, LOADING);
        assert.deepStrictEqual(shown, SHOWN);
      }),
  );

  it.effect(
    "shows Signed in with the connection warning and Check again when the settings open on an unsettled sign-in and the read gets no answer again",
    () =>
      Effect.gen(function* () {
        const tab = yield* settingTabOver(
          signedIn(AccountRead.Unread({ warning: Warning.Connection() })),
        );

        const reading = yield* tab.shownAfter(tab.open);
        const shown = yield* tab.shownAfter(
          tab.send(
            AccountEvent.AccountLoadFailed({
              session: SESSION,
              warning: Warning.Connection(),
            }),
          ),
        );

        assert.deepStrictEqual(reading, LOADING);
        assert.deepStrictEqual(shown, NO_CONNECTION);
      }),
  );
});
