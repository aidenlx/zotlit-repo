import { Effect, Layer } from "effect";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";

import { connectAttachmentStore } from "#core/attachment-file/worker-host.ts";
import { ResourcePackPlatform } from "#obsidian/managed-binary/pack-platform.ts";
import { requiredEntry } from "#obsidian/managed-binary/required-entry.ts";
import { storeFailed } from "#worker/attachment-file/file-store.ts";
import { storeFolderPath } from "#worker/attachment-file/layout.ts";
import { AttachmentStore } from "#worker/attachment-file/store.ts";

/**
 * The attachment file store of this vault, in a Worker made from `workerScript`,
 * read at the first call. If the pack gives no script, the call fails, and the
 * next call reads again.
 */
export const layerAttachmentStore = (workerScript: PackScript) =>
  Layer.effect(
    AttachmentStore,
    Effect.gen(function* () {
      const app = yield* ObsidianApp;
      const { required } = yield* ResourcePackPlatform;
      return yield* connectAttachmentStore(
        requiredEntry(required, {
          source: workerScript,
          label: "attachment store worker",
        }).pipe(
          Effect.mapBoth({
            onSuccess: ({ bytes }) => bytes,
            onFailure: (damaged) => storeFailed(damaged),
          }),
        ),
        storeFolderPath(app.appId),
      );
    }),
  );
