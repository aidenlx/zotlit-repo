import { Effect, Layer, ManagedRuntime } from "effect";

import { logText } from "@zotlit/shared/log-text";

import { layerCloud } from "./cloud/index.ts";
import { ADDON_ID, DEV_READY_FILE_NAME } from "./constant.ts";
import { layerFileDownload } from "./files/download.ts";
import { layerPaperDetailsRequests } from "./files/paper-details.ts";
import { layerApplicationBlur } from "./kit/application-blur.ts";
import type { BootstrapReason } from "./kit/bootstrap-reasons.ts";
import { BOOTSTRAP_REASONS } from "./kit/bootstrap-reasons.ts";
import { layerClipboard } from "./kit/clipboard.ts";
import { layerZoteroDB } from "./kit/db.ts";
import { layerDialogs } from "./kit/dialogs.ts";
import { layerZoteroEnv, ZoteroEnv } from "./kit/env.ts";
import { layerZoteroFiles, ZoteroFiles } from "./kit/files.ts";
import { layerZoteroHttpPatch } from "./kit/http-patch.ts";
import { layerCompanionHttpClient } from "./kit/http.ts";
import type { ColumnRefused } from "./kit/item-tree.ts";
import { layerItemTree } from "./kit/item-tree.ts";
import { layerL10n } from "./kit/l10n.ts";
import { layerLauncher } from "./kit/launcher.ts";
import { layerLibrary } from "./kit/library.ts";
import { getLogger } from "./kit/log.ts";
import { layerMainWindows, MainWindowHooks } from "./kit/main-windows.ts";
import type { MenuRefused } from "./kit/menus.ts";
import { layerMenus } from "./kit/menus.ts";
import { layerZoteroNotifier } from "./kit/notifier.ts";
import { layerPaperDetails } from "./kit/paper-details.ts";
import { layerZoteroPrefs } from "./kit/prefs.ts";
import { layerProgressNotice } from "./kit/progress-notice.ts";
import { layerReaderKit } from "./kit/reader.ts";
import { completeSandboxGlobals } from "./kit/sandbox.ts";
import { layerZoteroServer } from "./kit/server.ts";
import { layerStoredFiles } from "./kit/stored-files.ts";
import { layerZoteroWindows } from "./kit/windows.ts";
import { layerLogging } from "./lib/logger.ts";
import { layerCompanionMenus } from "./menus/index.ts";
import { layerNoteStatus } from "./note-status/index.ts";
import { layerNotify } from "./notify/index.ts";
import { layerCompanionPrefs, layerPrefPane } from "./prefs/index.ts";
import { layerSettingsPane } from "./prefs/pane/index.tsx";
import { layerDatabaseStatus } from "./status/index.ts";
import { layerDirectUpload } from "./storage/direct-upload.ts";

export interface PluginData {
  id: string;
  version: string;
  rootURI: string;
}

const logger = getLogger(["zotlit", "zotero"]);

const layerFeatures = (data: PluginData, reason: BootstrapReason) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      yield* Effect.logInfo("startup").pipe(
        Effect.annotateLogs({
          version: logText("version", data.version),
          id: ADDON_ID,
          reason: BOOTSTRAP_REASONS[reason],
        }),
      );
      if (__DEV__) {
        const { profileDir } = yield* ZoteroEnv;
        const files = yield* ZoteroFiles;
        yield* files.temporary(profileDir, DEV_READY_FILE_NAME, data.version);
      }
    }),
  );

const layerKit = Layer.mergeAll(
  layerZoteroNotifier,
  layerZoteroDB,
  layerZoteroFiles,
  layerCompanionHttpClient,
  layerZoteroHttpPatch,
  layerMenus,
  layerLibrary,
  layerReaderKit,
  layerLauncher,
  layerClipboard,
  layerDialogs,
  layerItemTree,
  layerProgressNotice,
  layerZoteroServer,
  layerStoredFiles,
  layerPaperDetails,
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
    Layer.provide(layerNoteStatus),
    Layer.provide(layerDatabaseStatus),
    Layer.provide(layerFileDownload),
    Layer.provide(layerPaperDetailsRequests),
    Layer.provide(layerSettingsPane),
    Layer.provide(
      __CLOUD_LINE__ === null
        ? Layer.empty
        : Layer.merge(
            layerDirectUpload(__CLOUD_LINE__),
            layerCloud(__CLOUD_LINE__, data.version),
          ),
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
  #runtime: ManagedRuntime.ManagedRuntime<
    never,
    ColumnRefused | MenuRefused
  > | null = null;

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
