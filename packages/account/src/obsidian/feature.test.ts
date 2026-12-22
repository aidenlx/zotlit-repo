import { it as effectIt } from "@effect/vitest";
import { Effect, Layer } from "effect";
import type { App, PluginManifest, SecretStorage } from "obsidian";
import { describe, expect, onTestFinished, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { layerCloudFiles } from "./cloud-files.ts";
import { accountOn } from "./feature.ts";
import { SESSION_SECRET_KEY } from "./storage.ts";

describe("the account feature of a build with a cloud line", () => {
  const feature = accountOn("beta", { cloudFiles: layerCloudFiles });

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
