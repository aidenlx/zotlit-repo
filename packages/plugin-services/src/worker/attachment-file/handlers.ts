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
        Close: ({ file }) => store.close(file),
        Drop: ({ file }) => store.drop(file),
        Evict: ({ goal, open }) => store.evict(goal, { open }),
        SetKept: ({ indexedKey, kept }) => store.setKept(indexedKey, kept),
        KeptItems: () => store.keptItems,
        Usage: () => store.usage,
        Holdings: () => store.holdings,
        Begin: ({ file, owner }) => store.begin(file, owner),
        Stage: ({ part, offset, bytes }) => store.stage(part, offset, bytes),
        Commit: ({ part }) => store.commit(part),
        Discard: ({ part }) => store.discard(part),
      }),
    ),
  );
