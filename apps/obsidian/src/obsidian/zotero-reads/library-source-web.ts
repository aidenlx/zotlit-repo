import { Effect, Layer, Stream } from "effect";
import { HttpClient } from "effect/http";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import {
  windowFocus,
  windowInput,
} from "@zotlit/plugin-services/obsidian/library-source/focus.ts";
import type {
  LibrarySourcePorts,
  WebStart,
} from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { ReplicaRoot } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { WEB_API_URL_KEY } from "@zotlit/plugin-services/obsidian/library-source/storage-keys.ts";
import {
  listOtherPools,
  openOrigin,
  removeOriginDirectory,
  removeOtherPool,
} from "@zotlit/plugin-services/obsidian/library-source/stored-replica.ts";

import { readOnlineAccess } from "./online-access.ts";
import { readRefusalNotice } from "./read-refusal-notice.ts";
import { readServerSchemaVersion } from "./schema-version.ts";
import { ZoteroReadsWebWorker } from "./web-worker-client.ts";

const KEY_SETTINGS_URL = "https://www.zotero.org/settings/keys";

export const layerWebReplicaRoot = Layer.effect(
  ReplicaRoot,
  Effect.gen(function* () {
    const app = yield* ObsidianApp;
    const worker = yield* ZoteroReadsWebWorker;
    const http = yield* HttpClient.HttpClient;
    const replicaDirectoryOf = Effect.map(
      Effect.promise(() => import("@zotlit/zotero-reads/client/web-worker.ts")),
      ({ replicaDirectory }) => replicaDirectory,
    );
    return ReplicaRoot.of({
      startWeb: Effect.fn("ReplicaRoot.startWeb")(function* (config) {
        return yield* worker.start({ config, http }).pipe(
          Effect.map((client): WebStart => ({ kind: "ready", client })),
          Effect.catchTags({
            RequiredPackDamaged: () =>
              Effect.succeed({ kind: "pack-damaged" } as const),
            WebWorkerCodeUnreadable: (error) =>
              Effect.as(
                Effect.logError(
                  "The online library Worker did not load",
                  error,
                ),
                { kind: "code-unreadable" } as const,
              ),
          }),
        );
      }),
      poolDirectory: Effect.map(replicaDirectoryOf, (directory) =>
        directory(app.appId),
      ).pipe(Effect.withSpan("ReplicaRoot.poolDirectory")),
      removeStoredReplica: removeOriginDirectory,
      otherStoredReplicas: Effect.map(
        listOtherPools({ open: openOrigin, thisVault: app.appId }),
        (folders) => ({ scope: "other-folders", folders }) as const,
      ).pipe(Effect.withSpan("ReplicaRoot.otherStoredReplicas")),
      removeOtherStoredReplica: Effect.fn(
        "ReplicaRoot.removeOtherStoredReplica",
      )(function* (id) {
        yield* removeOtherPool({
          open: openOrigin,
          thisVault: app.appId,
          target: id,
        });
      }),
    });
  }),
);

export const sharedPorts = Effect.fn("LibrarySource.sharedPorts")(function* (
  systemLanguage: Effect.Effect<string | null>,
) {
  const app = yield* ObsidianApp;
  const workspace = yield* Workspace;
  const http = yield* HttpClient.HttpClient;
  return {
    systemLanguage,
    onReadRefused: readRefusalNotice(),
    focused: windowFocus(workspace.changes, workspace.windows),
    input: windowInput(workspace.changes, workspace.windows),
    networkReturns: Stream.fromEventListener(window, "online"),
    webSocket: (url) => new WebSocket(url),
    secrets: app.secretStorage,
    ...(__WEB_API_URL_OVERRIDE__ && {
      webApiUrlOverride: Effect.sync((): unknown =>
        app.loadLocalStorage(WEB_API_URL_KEY),
      ),
    }),
    serverSchemaVersion: (baseUrl) =>
      readServerSchemaVersion(baseUrl).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      ),
    onlineAccess: {
      read: (access) =>
        readOnlineAccess(access).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        ),
      openKeySettings: Effect.sync(() => {
        window.open(KEY_SETTINGS_URL);
      }),
    },
    reload: Effect.sync(() => {
      app.commands.executeCommandById("app:reload");
    }),
  } satisfies LibrarySourcePorts;
});
