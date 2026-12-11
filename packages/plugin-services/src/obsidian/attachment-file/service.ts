import { Effect, Layer } from "effect";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { inflateEmbedded } from "@zotlit/plugin-kernel/worker/embedded-text.ts";

import { connectAttachmentStore } from "#core/attachment-file/worker-host.ts";
import { storeFailed } from "#worker/attachment-file/file-store.ts";
import { storeFolderPath } from "#worker/attachment-file/layout.ts";
import { AttachmentStore } from "#worker/attachment-file/store.ts";

/**
 * The attachment file store of this vault, in a Worker made from the deflated
 * text that `deflatedWorker` gives, inflated at the first call.
 */
export const layerAttachmentStore = (deflatedWorker: () => string) =>
  Layer.effect(
    AttachmentStore,
    Effect.gen(function* () {
      const app = yield* ObsidianApp;
      return yield* connectAttachmentStore(
        Effect.tryPromise({
          try: () => inflateEmbedded(deflatedWorker()),
          catch: storeFailed,
        }),
        storeFolderPath(app.appId),
      );
    }),
  );
