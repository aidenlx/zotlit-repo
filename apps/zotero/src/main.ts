import { Context, Effect, FiberSet, Layer, ManagedRuntime } from "effect";
import type { HttpClient } from "effect/http";

import { registerCloud } from "./cloud/index.ts";
import { DEV_READY_FILE_NAME } from "./constant.ts";
import { layerApplicationBlur } from "./kit/application-blur.ts";
import { layerZoteroDB } from "./kit/db.ts";
import { layerZoteroHttpPatch } from "./kit/http-patch.ts";
import { layerCompanionHttpClient } from "./kit/http.ts";
import { legacy } from "./kit/legacy.ts";
import { layerZoteroNotifier } from "./kit/notifier.ts";
import { completeSandboxGlobals } from "./kit/sandbox.ts";
import { layerZoteroWindows } from "./kit/windows.ts";
import type { BootstrapReason } from "./lib/bootstrap-reasons.ts";
import { BOOTSTRAP_REASONS } from "./lib/bootstrap-reasons.ts";
import { attachFluentToWindow } from "./lib/l10n.ts";
import { logger, setupLogging } from "./lib/logger.ts";
import { registerMenus } from "./menus/index.ts";
import { registerNoteStatus } from "./note-status/index.ts";
import { checkpointPort, layerNotify } from "./notify/index.ts";
import { registerPrefPane } from "./prefs/index.ts";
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

const devReadyFile = (version: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const path = PathUtils.join(Zotero.Profile.dir, DEV_READY_FILE_NAME);
      await Zotero.File.putContentsAsync(path, version);
      return path;
    }),
    (path) => Effect.promise(() => Zotero.File.removeIfExists(path)),
  );

const layerFeatures = (data: PluginData, reason: BootstrapReason) =>
  Layer.effect(
    CompanionHooks,
    Effect.gen(function* () {
      for (const window of Zotero.getMainWindows())
        attachFluentToWindow(window);
      yield* Effect.promise(() => registerPrefPane(data.id));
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
      logger.info("startup", {
        version: data.version,
        id: data.id,
        reason: BOOTSTRAP_REASONS[reason],
      });
      if (__DEV__) yield* devReadyFile(data.version);
      return {
        onMainWindowLoad(window) {
          attachFluentToWindow(window);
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
    Layer.provide(Layer.effectDiscard(legacy(setupLogging))),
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
