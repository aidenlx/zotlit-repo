import { Effect, Option } from "effect";

import { makeFileStore } from "./file-store.ts";
import type { StoreFolder } from "./layout.ts";
import { AttachmentStoreRpc } from "./rpc.ts";

export const layerAttachmentStoreHandlers = (folder: StoreFolder) =>
  AttachmentStoreRpc.toLayer(
    Effect.map(makeFileStore(folder), (store) =>
      AttachmentStoreRpc.of({
        Find: ({ attachmentKey }) =>
          Effect.map(store.find(attachmentKey), (found) =>
            Option.getOrNull(found),
          ),
        Open: ({ file, owner }) => store.open(file, owner),
        Read: ({ file, offset, length }) =>
          Effect.map(store.read(file, offset, length), (bytes) =>
            Option.getOrNull(bytes),
          ),
        Write: ({ file, offset, bytes }) => store.write(file, offset, bytes),
        Drop: ({ file }) => store.drop(file),
        Evict: ({ limit, keptItems, open }) =>
          store.evict(limit, { keptItems, open }),
        Usage: ({ keptItems }) => store.usage(keptItems),
      }),
    ),
  );
