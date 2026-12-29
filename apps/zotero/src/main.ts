import { Effect, FiberSet, Layer, ManagedRuntime } from "effect";
import type { HttpClient } from "effect/http";

import { logText } from "@zotlit/shared/log-text";

import { registerCloud } from "./cloud/index.ts";
import { ADDON_ID, DEV_READY_FILE_NAME } from "./constant.ts";
import { layerApplicationBlur } from "./kit/application-blur.ts";
import type { BootstrapReason } from "./kit/bootstrap-reasons.ts";
import { BOOTSTRAP_REASONS } from "./kit/bootstrap-reasons.ts";
import { layerClipboard } from "./kit/clipboard.ts";
import { layerZoteroDB } from "./kit/db.ts";
import { layerDialogs } from "./kit/dialogs.ts";
import { layerZoteroEnv, ZoteroEnv } from "./kit/env.ts";
import { layerZoteroHttpPatch } from "./kit/http-patch.ts";
import { layerCompanionHttpClient } from "./kit/http.ts";
import { layerL10n } from "./kit/l10n.ts";
import { layerLauncher } from "./kit/launcher.ts";
import { legacy } from "./kit/legacy.ts";
import { layerLibrary, Library } from "./kit/library.ts";
import { getLogger } from "./kit/log.ts";
import {
  layerMainWindows,
  MainWindowHooks,
  MainWindows,
} from "./kit/main-windows.ts";
import type { MenuRefused } from "./kit/menus.ts";
import { layerMenus } from "./kit/menus.ts";
import { layerZoteroNotifier } from "./kit/notifier.ts";
import { layerZoteroPrefs } from "./kit/prefs.ts";
import { layerReaderKit } from "./kit/reader.ts";
import { completeSandboxGlobals } from "./kit/sandbox.ts";
import { layerZoteroWindows } from "./kit/windows.ts";
import { layerLogging } from "./lib/logger.ts";
import { layerCompanionMenus } from "./menus/index.ts";
import { registerNoteStatus } from "./note-status/index.ts";
import { layerNotify } from "./notify/index.ts";
import { layerCompanionPrefs, layerPrefPane } from "./prefs/index.ts";
import { layerDatabaseStatus } from "./status/index.ts";
import { layerDirectUpload } from "./storage/direct-upload.ts";

export interface PluginData {
  id: string;
  version: string;
  rootURI: string;
}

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
  Layer.effectDiscard(
    Effect.gen(function* () {
      const env = yield* ZoteroEnv;
      if (__CLOUD_LINE__ !== null) {
        const line = __CLOUD_LINE__;
        const run = yield* FiberSet.makeRuntime<HttpClient.HttpClient>();
        yield* legacy(() => registerCloud(run, line, data.version));
      }
      const library = yield* Library;
      const noteStatus = yield* legacy(() =>
        registerNoteStatus(data.id, library),
      );
      const mainWindows = yield* MainWindows;
      yield* mainWindows.each((window) =>
        Effect.sync(() => noteStatus.attachWindow(window)),
      );
      yield* Effect.logInfo("startup").pipe(
        Effect.annotateLogs({
          version: logText("version", data.version),
          id: ADDON_ID,
          reason: BOOTSTRAP_REASONS[reason],
        }),
      );
      if (__DEV__) yield* devReadyFile(data.version, env.profileDir);
    }),
  );

const layerKit = Layer.mergeAll(
  layerZoteroNotifier,
  layerZoteroDB,
  layerCompanionHttpClient,
  layerZoteroHttpPatch,
  layerMenus,
  layerLibrary,
  layerReaderKit,
  layerLauncher,
  layerClipboard,
  layerDialogs,
).pipe(
  Layer.provideMerge(
    layerApplicationBlur.pipe(Layer.provideMerge(layerZoteroWindows)),
  ),
);

const layerCompanion = (
  data: PluginData,
  reason: BootstrapReason,
  hooks: MainWindowHooks,
) =>
  layerFeatures(data, reason).pipe(
    Layer.provide(layerDatabaseStatus),
    Layer.provide(
      __CLOUD_LINE__ === null ? Layer.empty : layerDirectUpload(__CLOUD_LINE__),
    ),
    Layer.provide(layerCompanionMenus),
    Layer.provide(layerNotify),
    Layer.provide(layerKit),
    Layer.provide(layerPrefPane(data.id)),
    Layer.provide(layerL10n),
    Layer.provide(layerMainWindows(hooks)),
    Layer.provide(layerLogging),
    Layer.provide(layerCompanionPrefs),
    Layer.provide(Layer.mergeAll(layerZoteroPrefs, layerZoteroEnv)),
  );

export class ZotLitZotero {
  readonly #data: PluginData;
  readonly #hooks = new MainWindowHooks();
  #runtime: ManagedRuntime.ManagedRuntime<never, MenuRefused> | null = null;

  constructor(data: PluginData) {
    this.#data = data;
  }

  async startup(reason: BootstrapReason): Promise<void> {
    completeSandboxGlobals();
    this.#runtime = ManagedRuntime.make(
      layerCompanion(this.#data, reason, this.#hooks),
    );
    await this.#runtime.context();
  }

  async shutdown(reason: BootstrapReason): Promise<void> {
    logger.info("shutdown", { reason: BOOTSTRAP_REASONS[reason] });
    await this.#runtime?.dispose();
  }

  onMainWindowLoad(window: Window): void {
    this.#hooks.windows.opened(window);
  }

  onMainWindowUnload(window: Window): void {
    this.#hooks.windows.closed(window);
  }

  onLibraryViewLoad(view: _ZoteroTypes.LibraryView): void {
    this.#hooks.libraryViews.opened(view);
  }

  onLibraryViewUnload(view: _ZoteroTypes.LibraryView): void {
    this.#hooks.libraryViews.closed(view);
  }
}
