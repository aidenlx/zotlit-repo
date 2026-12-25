import { Effect, Layer } from "effect";

import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";

import { connectAttachmentStore } from "#core/attachment-file/worker-host.ts";
import { packNotice } from "#obsidian/managed-binary/pack-notice.ts";
import { ResourcePackPlatform } from "#obsidian/managed-binary/pack-platform.ts";
import { packStatusSentence } from "#obsidian/managed-binary/pack-row.ts";
import { storeFailed } from "#worker/attachment-file/file-store.ts";
import { storeFolderPath } from "#worker/attachment-file/layout.ts";
import { AttachmentStore } from "#worker/attachment-file/store.ts";

/**
 * The attachment file store of this vault, in a Worker made from `workerScript`,
 * read at the first call. If the pack gives no script, the call fails, the pack
 * prompt shows, and the next call reads again.
 */
export const layerAttachmentStore = (workerScript: PackScript) =>
  Layer.effect(
    AttachmentStore,
    Effect.gen(function* () {
      const app = yield* ObsidianApp;
      const pack = (yield* ResourcePackPlatform).core;
      const notices = yield* Effect.context<
        DeviceStorage | Notifier | PluginHost
      >();
      return yield* connectAttachmentStore(
        pack
          .readScript(workerScript)
          .pipe(
            Effect.catchTag("PackScriptRefused", ({ status }) =>
              Effect.andThen(
                packNotice("core", status).pipe(Effect.provide(notices)),
                Effect.fail(
                  storeFailed(new Error(packStatusSentence("core", status))),
                ),
              ),
            ),
          ),
        storeFolderPath(app.appId),
      );
    }),
  );
