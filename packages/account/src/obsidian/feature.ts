import { Effect, Layer, Stream } from "effect";
import type { App } from "obsidian";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { allVaultsStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import {
  defineFeature,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";

import { layerBrowser } from "./browser.ts";
import { authCallbackLink } from "./callback-link.ts";
import { accountPage } from "./settings-page.ts";
import {
  CLOUD_ORIGINS_KEY,
  pendingStore,
  ROUTE_NAMESPACE,
  tokenStore,
  vaultSecretIds,
} from "./storage.ts";

import { Account, layerAccount } from "#core/account.ts";
import { cloudConfig } from "#core/cloud.ts";
import { PendingStore, RevocationStore, TokenStore } from "#core/ports.ts";
import { layerCloudHttpClient } from "#core/transport.ts";

export const accountOff = defineFeature({
  name: "account",
  settingTab: { entries: { account: () => [] } },
});

export function accountOn(
  line: WorkerLine,
  originsOverride?: (app: App) => unknown,
) {
  return defineFeature({
    name: "account",
    services: [
      serviceGroup(
        "Account",
        { provides: [Account] },
        Layer.unwrap(
          Effect.gen(function* () {
            const { app, manifest } = yield* PluginHost;
            const secretIds = yield* vaultSecretIds({
              appId: app.appId,
              secrets: app.secretStorage,
              vault: app,
            });
            return layerAccount({
              vaultId: app.appId,
              clientVersion: manifest.version,
              config: Effect.sync(() =>
                cloudConfig(line, originsOverride?.(app)),
              ),
            }).pipe(
              Layer.provide([
                Layer.succeed(
                  PendingStore,
                  pendingStore({
                    allVaults: allVaultsStorage(ROUTE_NAMESPACE),
                    vault: app,
                  }),
                ),
                layerBrowser,
                Layer.succeed(
                  TokenStore,
                  tokenStore(app.secretStorage, secretIds.session),
                ),
                Layer.succeed(
                  RevocationStore,
                  RevocationStore.of(
                    tokenStore(app.secretStorage, secretIds.revocation),
                  ),
                ),
                layerCloudHttpClient,
              ]),
            );
          }),
        ),
      ),
    ],
    protocol: [authCallbackLink],
    settingTab: {
      entries: { account: (ctx) => [accountPage(ctx)] },
      rebuild: [
        Effect.map(Account, (account) => Stream.drop(account.changes, 1)),
      ],
    },
  });
}

export const account =
  __CLOUD_LINE__ === null
    ? accountOff
    : accountOn(
        __CLOUD_LINE__,
        __CLOUD_LINE__ === "production"
          ? undefined
          : (app): unknown => app.loadLocalStorage(CLOUD_ORIGINS_KEY),
      );
