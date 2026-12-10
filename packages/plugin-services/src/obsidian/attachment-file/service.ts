import { Effect, Layer } from "effect";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";

import { connectAttachmentStore } from "#core/attachment-file/worker-host.ts";
import { storeFolderPath } from "#worker/attachment-file/layout.ts";
import { AttachmentStore } from "#worker/attachment-file/store.ts";

/** The attachment file store of this vault, in a Worker made from `workerSource`. */
export const layerAttachmentStore = (workerSource: string) =>
  Layer.effect(
    AttachmentStore,
    Effect.gen(function* () {
      const app = yield* ObsidianApp;
      return yield* connectAttachmentStore(
        workerSource,
        storeFolderPath(app.appId),
      );
    }),
  );
