import type { ZoteroReadsWebWorker } from "#obsidian/zotero-reads/web-worker-client.ts";
import { Effect, FileSystem, Layer, Ref } from "effect";
import { requestUrl } from "obsidian";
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
import { makePackEntry } from "@zotlit/plugin-services/obsidian/managed-binary/pack-entry.ts";
import type { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";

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

type ReplicaWorker =
  | { readonly state: "not-started" }
  | { readonly state: "started"; readonly withSearch: boolean };

const layerNodeReplicaRoot = Layer.effect(
  ReplicaRoot,
  Effect.gen(function* () {
    const app = yield* ObsidianApp;
    const fs = yield* FileSystem.FileSystem;
    const tokenizer = yield* SearchTokenizer;
    const script = yield* makePackEntry({
      pack: "core",
      source: workerScript,
      label: "online library worker",
      logCategory: ["zotero-reads"],
    });
    const userData = () => requireElectronRemote().app.getPath("userData");
    const worker = yield* Ref.make<ReplicaWorker>({ state: "not-started" });
    return ReplicaRoot.of({
      startWeb: Effect.fn("ReplicaRoot.startWeb")(
        function* (config) {
          const { startReplicaWorker } = yield* Effect.promise(
            () => import("@zotlit/zotero-reads/client/web-worker.ts"),
          );
          const { bytes } = yield* script.read;
          const searchTokenizer = yield* tokenizer.library;
          yield* Effect.acquireRelease(
            Ref.set(worker, {
              state: "started",
              withSearch: searchTokenizer !== null,
            }),
            () => Ref.set(worker, { state: "not-started" }),
          );
          const client = yield* startReplicaWorker(bytes, {
            config,
            replicaFolder: config.poolDirectory,
            searchTokenizer,
            send: requestUrl,
          });
          return { kind: "ready", client } as const;
        },
        Effect.catch(({ status }) => Effect.succeed(status)),
      ),
      poolDirectory: Effect.sync(() =>
        replicaFolder(userData(), app.appId),
      ).pipe(Effect.withSpan("ReplicaRoot.poolDirectory")),
      searchArrived: Effect.flatMap(Ref.get(worker), (now) =>
        now.state === "started" && !now.withSearch
          ? Effect.map(tokenizer.library, (library) => library !== null)
          : Effect.succeed(false),
      ),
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
    > =>
      __DEV__ && app.loadLocalStorage(ONLINE_LIBRARY_ROOT_KEY) === "web"
        ? layerWebReplicaRoot
        : layerNodeReplicaRoot,
  ),
);
