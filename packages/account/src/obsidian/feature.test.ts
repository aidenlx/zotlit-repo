import { it as effectIt } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import type { App, PluginManifest, SecretStorage } from "obsidian";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import { AccountZotero } from "@zotlit/obsidian-kit/account-zotero.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { settingDefinitions } from "@zotlit/plugin-shell/obsidian/setting-tab/tab.ts";

import { CloudFiles, layerCloudFiles } from "./cloud-files.ts";
import { accountOff, accountOn } from "./feature.ts";
import { SignInSurface } from "./sign-in-surface.ts";
import { SESSION_SECRET_KEY } from "./storage.ts";

import { Account } from "#core/account.ts";
import {
  accountAction,
  authCallbackAction,
  signedOutAction,
} from "#core/callback-action.ts";

describe("the account feature of a build with no cloud line", () => {
  it("adds no link action and no reason to rebuild the setting tab", () => {
    expect(accountOff.registrations).toEqual([]);
    expect(accountOff.protocol).toEqual([]);
    expect(accountOff.settingTab.rebuild ?? []).toEqual([]);
  });

  effectIt.effect(
    "gives the Library View no account entry, features no plan and Mobile no ZotLit Cloud files",
    () =>
      Effect.gen(function* () {
        expect(
          accountOff.services.flatMap((group) =>
            group.provides.map((tag) => tag.key),
          ),
        ).toEqual([
          AccountEntry.key,
          AccountPlan.key,
          CloudFiles.key,
          AccountZotero.key,
        ]);
        const [entry, plan, files, zotero] = yield* Effect.all(
          [AccountEntry, AccountPlan, CloudFiles, AccountZotero],
          { concurrency: 1 },
        ).pipe(Effect.provide(accountOff.services[0]!.layer));
        expect(Option.isNone(entry)).toBe(true);
        expect(Option.isNone(plan)).toBe(true);
        expect(Option.isNone(files)).toBe(true);
        expect(Option.isNone(zotero)).toBe(true);
      }),
  );

  it("leaves the place of the Account group in the setting tab empty", () => {
    const definitions = settingDefinitions(
      stubService<SettingTabContext>("SettingTabContext", {}),
      [accountOff],
      { top: ["account"], pages: [] },
    );

    expect(definitions).toEqual([
      { type: "group", id: "settings_pages", items: [] },
    ]);
  });
});

describe("the account feature of a build with a cloud line", () => {
  const feature = accountOn("beta", { cloudFiles: layerCloudFiles });

  it("registers the account action of the cloud pages, the callback action of the sign-in and the return action of the sign-out", () => {
    expect(feature.protocol.map(({ action }) => action)).toEqual([
      accountAction,
      authCallbackAction,
      signedOutAction,
    ]);
  });

  it("gives the Account service, the Sign-in dialog, the account entry, the plan, the files, the sign-in command and the Account group", () => {
    expect(
      feature.services.flatMap((group) => group.provides.map((tag) => tag.key)),
    ).toEqual([
      Account.key,
      SignInSurface.key,
      AccountEntry.key,
      AccountPlan.key,
      CloudFiles.key,
      AccountZotero.key,
    ]);
    expect(feature.registrations.map(({ name }) => name)).toEqual([
      "SignInCommand",
    ]);
    expect(Object.keys(feature.settingTab.entries ?? {})).toEqual(["account"]);
    expect(feature.settingTab.rebuild).toHaveLength(1);
  });

  effectIt.effect(
    "ends at start-up the route records of its vault under its own key prefix and removes an unreadable session record of its vault, and leaves each other key, each other secret and the session record of another vault",
    () =>
      Effect.gen(function* () {
        const route = JSON.stringify({
          state: "old",
          vaultId: "vault-a",
          expires: 0,
        });
        const secrets: Record<string, string> = {
          "zotlit-cloud-session-7db47cc7c11d891553325ede0154513b":
            "no session record",
          "zotlit-cloud-session-9f9f5111f7b27a781f1f1ddde5ebc2dd":
            "the record of another vault",
          "another-secret": "kept",
        };
        const values: Record<string, string> = {
          "zotlit-auth-route:old": route,
          "another-feature:old": route,
        };
        vi.stubGlobal(
          "localStorage",
          Object.assign(
            Object.create({
              getItem: (key: string) => values[key] ?? null,
              removeItem(this: Record<string, string>, key: string) {
                delete values[key];
                delete this[key];
              },
            }) as Record<string, string>,
            values,
          ),
        );
        onTestFinished(() => {
          vi.unstubAllGlobals();
        });
        const vaultValues = new Map<string, unknown>([
          [
            SESSION_SECRET_KEY,
            "zotlit-cloud-session-7db47cc7c11d891553325ede0154513b",
          ],
        ]);
        const host = stubService<PluginHost["Service"]>("PluginHost", {
          app: stubService<App>("App", {
            appId: "vault-a",
            loadLocalStorage: (key) => vaultValues.get(key) ?? null,
            saveLocalStorage: (key, value) => {
              vaultValues.set(key, value);
            },
            secretStorage: stubService<SecretStorage>("SecretStorage", {
              getSecret: (id) => secrets[id] ?? null,
              setSecret: (id, secret) => {
                secrets[id] = secret;
              },
            }),
          }),
          manifest: stubService<PluginManifest>("PluginManifest", {
            version: "2.3.0",
          }),
        });

        yield* Layer.build(
          Layer.provide(feature.services[0]!.layer, [
            Layer.succeed(PluginHost, host),
            layerTestObsidianEnv(),
            testNotifier().layer,
          ]),
        );

        expect(values).toEqual({ "another-feature:old": route });
        expect(secrets).toEqual({
          "zotlit-cloud-session-7db47cc7c11d891553325ede0154513b": "",
          "zotlit-cloud-session-9f9f5111f7b27a781f1f1ddde5ebc2dd":
            "the record of another vault",
          "another-secret": "kept",
        });
      }),
  );
});
