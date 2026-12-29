import { Effect, Layer, Stream } from "effect";
import type { App } from "obsidian";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { cloudConfig } from "@zotlit/device-grant/cloud.ts";
import { layerCloudHttpClient } from "@zotlit/device-grant/transport.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import { AccountZotero } from "@zotlit/obsidian-kit/account-zotero.ts";
import { CloudPdfTexts } from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import { allVaultsStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import {
  defineFeature,
  registration,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";

import { layerBrowser } from "./browser.ts";
import {
  accountLink,
  authCallbackLink,
  signedOutLink,
} from "./callback-link.ts";
import {
  CloudFiles,
  layerCloudFiles,
  layerNoCloudFiles,
} from "./cloud-files.ts";
import { layerCloudPdfTexts, layerNoCloudPdfTexts } from "./cloud-pdf-texts.ts";
import { layerAccountEntry, layerNoAccountEntry } from "./entry.ts";
import { layerAccountPlan, layerNoAccountPlan } from "./plan.ts";
import { accountGroup } from "./settings-page.ts";
import { layerSignInCommand } from "./sign-in-command.ts";
import { layerSignInSurface, SignInSurface } from "./sign-in-surface.ts";
import {
  CLOUD_ORIGINS_KEY,
  pendingStore,
  ROUTE_NAMESPACE,
  tokenStore,
  vaultSecretIds,
} from "./storage.ts";
import {
  layerAccountZotero,
  layerNoAccountZotero,
} from "./zotero-connection.ts";

import { Account, layerAccount } from "#core/account.ts";
import { PendingStore, RevocationStore, TokenStore } from "#core/ports.ts";

export const accountOff = defineFeature({
  name: "account",
  services: [
    serviceGroup(
      "AccountEntry",
      {
        provides: [
          AccountEntry,
          AccountPlan,
          CloudFiles,
          CloudPdfTexts,
          AccountZotero,
        ],
      },
      Layer.mergeAll(
        layerNoAccountEntry,
        layerNoAccountPlan,
        layerNoCloudFiles,
        layerNoCloudPdfTexts,
        layerNoAccountZotero,
      ),
    ),
  ],
  settingTab: { entries: { account: () => [] } },
});

export function accountOn(
  line: WorkerLine,
  {
    cloudFiles,
    originsOverride,
  }: {
    readonly cloudFiles: Layer.Layer<CloudFiles, never, Account>;
    readonly originsOverride?: ((app: App) => unknown) | undefined;
  },
) {
  return defineFeature({
    name: "account",
    services: [
      serviceGroup(
        "Account",
        {
          provides: [
            Account,
            SignInSurface,
            AccountEntry,
            AccountPlan,
            CloudFiles,
            CloudPdfTexts,
            AccountZotero,
          ],
        },
        Layer.unwrap(
          Effect.gen(function* () {
            const { app, version } = yield* PluginHost;
            const secretIds = yield* vaultSecretIds(app);
            const layer = layerAccount({
              vaultId: app.appId,
              clientVersion: version,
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
            return Layer.mergeAll(
              layerAccountEntry,
              layerAccountPlan,
              cloudFiles,
              layerCloudPdfTexts,
              layerAccountZotero,
            ).pipe(
              Layer.provideMerge(layerSignInSurface),
              Layer.provideMerge(layer),
            );
          }),
        ),
      ),
    ],
    registrations: [registration("SignInCommand", layerSignInCommand)],
    protocol: [accountLink, authCallbackLink, signedOutLink],
    settingTab: {
      entries: { account: (ctx) => [accountGroup(ctx)] },
      rebuild: [
        Effect.flatMap(Account, (account) =>
          Effect.map(account.state, (start) =>
            Stream.make(start).pipe(
              Stream.concat(account.changes),
              Stream.changes,
              Stream.drop(1),
            ),
          ),
        ),
      ],
    },
  });
}

export const account =
  __CLOUD_LINE__ === null
    ? accountOff
    : accountOn(__CLOUD_LINE__, {
        cloudFiles: __CLOUD_FILES__ ? layerCloudFiles : layerNoCloudFiles,
        originsOverride: __DEV__
          ? (app): unknown => app.loadLocalStorage(CLOUD_ORIGINS_KEY)
          : undefined,
      });
