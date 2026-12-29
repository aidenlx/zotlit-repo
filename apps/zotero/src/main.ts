import { Context, Effect, FiberSet, Layer, ManagedRuntime } from "effect";
import type { HttpClient } from "effect/http";

import { logText } from "@zotlit/shared/log-text";

import { registerCloud } from "./cloud/index.ts";
import { ADDON_ID, DEV_READY_FILE_NAME } from "./constant.ts";
import { layerApplicationBlur } from "./kit/application-blur.ts";
import type { BootstrapReason } from "./kit/bootstrap-reasons.ts";
import { BOOTSTRAP_REASONS } from "./kit/bootstrap-reasons.ts";
import { layerZoteroDB } from "./kit/db.ts";
import { layerZoteroEnv, ZoteroEnv } from "./kit/env.ts";
import { layerZoteroHttpPatch } from "./kit/http-patch.ts";
import { layerCompanionHttpClient } from "./kit/http.ts";
import { L10n, layerL10n } from "./kit/l10n.ts";
import { legacy } from "./kit/legacy.ts";
import { getLogger } from "./kit/log.ts";
import { layerZoteroNotifier } from "./kit/notifier.ts";
import { layerZoteroPrefs } from "./kit/prefs.ts";
import { completeSandboxGlobals } from "./kit/sandbox.ts";
import { layerZoteroWindows } from "./kit/windows.ts";
import { layerLogging } from "./lib/logger.ts";
import { registerMenus } from "./menus/index.ts";
import { registerNoteStatus } from "./note-status/index.ts";
import { checkpointPort, layerNotify } from "./notify/index.ts";
import { layerCompanionPrefs, layerPrefPane } from "./prefs/index.ts";
import { registerDatabaseStatus } from "./status/index.ts";
import { layerDirectUpload } from "./storage/direct-upload.ts";

export interface PluginData {
  id: string;
  version: string;
  rootURI: string;
}

interface WindowHooks {
  onMainWindowLoad(window: Window): void;
  onLibraryViewLoad(window: Window): void;
  onMainWindowUnload(window: Window): void;
}

class CompanionHooks extends Context.Service<CompanionHooks, WindowHooks>()(
  "zotlit/zotero/CompanionHooks",
) {}

const logger = getLogger(["zotlit", "zotero"]);

const devReadyFile = (version: string, profileDir: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const path = PathUtils.join(profileDir, DEV_READY_FILE_NAME);
      await Zotero.File.putContentsAsync(path, version);
      return path;
    }),
    (path) => Effect.promise(() => Zotero.File.removeIfExists(path)),
  );

const layerFeatures = (data: PluginData, reason: BootstrapReason) =>
  Layer.effect(
    CompanionHooks,
    Effect.gen(function* () {
      const l10n = yield* L10n;
      const env = yield* ZoteroEnv;
      if (__CLOUD_LINE__ !== null) {
        const line = __CLOUD_LINE__;
        const run = yield* FiberSet.makeRuntime<HttpClient.HttpClient>();
        yield* legacy(() => registerCloud(run, line, data.version));
      }
      yield* legacy(() => registerMenus(data.id));
      const checkpoint = yield* checkpointPort;
      const databaseStatus = yield* legacy(() =>
        registerDatabaseStatus(checkpoint),
      );
      const noteStatus = yield* legacy(() => registerNoteStatus(data.id));
      yield* Effect.logInfo("startup").pipe(
        Effect.annotateLogs({
          version: logText("version", data.version),
          id: ADDON_ID,
          reason: BOOTSTRAP_REASONS[reason],
        }),
      );
      if (__DEV__) yield* devReadyFile(data.version, env.profileDir);
      return {
        onMainWindowLoad(window) {
          l10n.attachWindow(window);
          noteStatus.attachWindow(window);
          databaseStatus.attachWindow(window);
        },
        onLibraryViewLoad(window) {
          databaseStatus.attachWindow(window);
        },
        onMainWindowUnload(window) {
          databaseStatus.detachWindow(window);
        },
      };
    }),
  );

const layerKit = Layer.mergeAll(
  layerZoteroNotifier,
  layerZoteroDB,
  layerCompanionHttpClient,
  layerZoteroHttpPatch,
).pipe(
  Layer.provideMerge(
    layerApplicationBlur.pipe(Layer.provideMerge(layerZoteroWindows)),
  ),
);

const layerCompanion = (data: PluginData, reason: BootstrapReason) =>
  layerFeatures(data, reason).pipe(
    Layer.provide(
      __CLOUD_LINE__ === null ? Layer.empty : layerDirectUpload(__CLOUD_LINE__),
    ),
    Layer.provide(layerNotify),
    Layer.provide(layerKit),
    Layer.provide(layerPrefPane(data.id)),
    Layer.provide(layerL10n),
    Layer.provide(layerLogging),
    Layer.provide(layerCompanionPrefs),
    Layer.provide(Layer.mergeAll(layerZoteroPrefs, layerZoteroEnv)),
  );

export class ZotLitZotero {
  readonly #data: PluginData;
  #runtime: ManagedRuntime.ManagedRuntime<CompanionHooks, never> | null = null;
  #hooks: WindowHooks | null = null;

  constructor(data: PluginData) {
    this.#data = data;
  }

  async startup(reason: BootstrapReason): Promise<void> {
    completeSandboxGlobals();
    const runtime = ManagedRuntime.make(layerCompanion(this.#data, reason));
    this.#runtime = runtime;
    this.#hooks = Context.get(await runtime.context(), CompanionHooks);
  }

  async shutdown(reason: BootstrapReason): Promise<void> {
    logger.info("shutdown", { reason: BOOTSTRAP_REASONS[reason] });
    await this.#runtime?.dispose();
  }

  onMainWindowLoad(window: Window): void {
    this.#hooks?.onMainWindowLoad(window);
  }

  onLibraryViewLoad(window: Window): void {
    this.#hooks?.onLibraryViewLoad(window);
  }

  onMainWindowUnload(window: Window): void {
    this.#hooks?.onMainWindowUnload(window);
  }
}
