import type { ZoteroReadsWebWorker } from "#obsidian/zotero-reads/web-worker-client.ts";
import { Effect, FileSystem, Layer } from "effect";
import { HttpClient } from "effect/http";
import workerScript from "virtual:zotero-reads-worker";

import { requireElectronRemote } from "@zotlit/obsidian-desktop/require.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import {
  listGoneVaultReplicas,
  removeGoneVaultReplica,
  removeVaultReplica,
  replicaFolder,
} from "@zotlit/plugin-services/desktop/library-source/stored-replica.ts";
import { SearchTokenizer } from "@zotlit/plugin-services/desktop/search-tokenizer/service.ts";
import { ReplicaRoot } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { ONLINE_LIBRARY_ROOT_KEY } from "@zotlit/plugin-services/obsidian/library-source/storage-keys.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { requiredEntry } from "@zotlit/plugin-services/obsidian/managed-binary/required-entry.ts";

import {
  layerWebReplicaRoot,
  sharedPorts,
} from "#obsidian/zotero-reads/library-source-web.ts";

const systemLanguage = Effect.sync((): string | null => {
  const fallback = navigator.languages[0] ?? null;
  try {
    return (
      requireElectronRemote().app.getPreferredSystemLanguages()[0] ?? fallback
    );
  } catch {
    return fallback;
  }
});

export const librarySourcePorts = sharedPorts(systemLanguage);

const layerNodeReplicaRoot = Layer.effect(
  ReplicaRoot,
  Effect.gen(function* () {
    const app = yield* ObsidianApp;
    const fs = yield* FileSystem.FileSystem;
    const tokenizer = yield* SearchTokenizer;
    const http = yield* HttpClient.HttpClient;
    const { required } = yield* ResourcePackPlatform;
    const script = requiredEntry(required, {
      source: workerScript,
      label: "online library worker",
      logCategory: ["zotero-reads"],
    });
    const userData = () => requireElectronRemote().app.getPath("userData");
    return ReplicaRoot.of({
      startWeb: Effect.fn("ReplicaRoot.startWeb")(
        function* (config) {
          const { startReplicaWorker } = yield* Effect.promise(
            () => import("@zotlit/zotero-reads/client/web-worker.ts"),
          );
          const { bytes } = yield* script;
          const search = yield* tokenizer.status;
          const client = yield* startReplicaWorker(bytes, {
            config,
            replicaFolder: config.poolDirectory,
            searchTokenizer: search.kind === "ready" ? search.file : null,
            http,
          });
          return { kind: "ready", client } as const;
        },
        Effect.catchTag("RequiredPackDamaged", () =>
          Effect.succeed({ kind: "pack-damaged" } as const),
        ),
      ),
      poolDirectory: Effect.sync(() =>
        replicaFolder(userData(), app.appId),
      ).pipe(Effect.withSpan("ReplicaRoot.poolDirectory")),
      removeStoredReplica: Effect.fn("ReplicaRoot.removeStoredReplica")(
        function* () {
          yield* removeVaultReplica({
            userData: userData(),
            thisVault: app.appId,
          });
        },
        Effect.provideService(FileSystem.FileSystem, fs),
      ),
      otherStoredReplicas: Effect.map(
        Effect.suspend(() =>
          listGoneVaultReplicas({ userData: userData(), thisVault: app.appId }),
        ),
        (folders) => ({ scope: "gone-vaults", folders }) as const,
      ).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.withSpan("ReplicaRoot.otherStoredReplicas"),
      ),
      removeOtherStoredReplica: Effect.fn(
        "ReplicaRoot.removeOtherStoredReplica",
      )(
        function* (id) {
          yield* removeGoneVaultReplica({
            userData: userData(),
            thisVault: app.appId,
            target: id,
          });
        },
        Effect.provideService(FileSystem.FileSystem, fs),
      ),
    });
  }),
);

export const layerDesktopReplicaRoot = Layer.unwrap(
  ObsidianApp.useSync(
    (
      app,
    ): Layer.Layer<
      ReplicaRoot,
      never,
      | ObsidianApp
      | ZoteroReadsWebWorker
      | ResourcePackPlatform
      | FileSystem.FileSystem
      | SearchTokenizer
      | HttpClient.HttpClient
    > =>
      __DEV__ && app.loadLocalStorage(ONLINE_LIBRARY_ROOT_KEY) === "web"
        ? layerWebReplicaRoot
        : layerNodeReplicaRoot,
  ),
);
