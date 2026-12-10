import type { StoreFolder } from "#core/attachment-file/layout.ts";
import { Effect, Option } from "effect";

import { makeFileStore } from "./file-store.ts";
import { AttachmentStoreRpc } from "./rpc.ts";

export const layerAttachmentStoreHandlers = (folder: StoreFolder) =>
  AttachmentStoreRpc.toLayer(
    Effect.map(makeFileStore(folder), (store) =>
      AttachmentStoreRpc.of({
        Find: ({ attachmentKey }) =>
          Effect.map(store.find(attachmentKey), (found) =>
            Option.getOrNull(found),
          ),
        Open: ({ file, attachmentKey, itemKey }) =>
          store.open(file, { attachmentKey, itemKey }),
        Read: ({ file, offset, length }) =>
          Effect.map(store.read(file, offset, length), (bytes) =>
            Option.getOrNull(bytes),
          ),
        Write: ({ file, offset, bytes }) => store.write(file, offset, bytes),
        Keep: ({ itemKey, kept }) => store.keep(itemKey, kept),
        Evict: ({ limit }) => store.evict(limit),
        Usage: () => store.usage,
      }),
    ),
  );
