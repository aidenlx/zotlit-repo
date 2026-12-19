import { Effect, Option } from "effect";

import { makeFileStore } from "./file-store.ts";
import type { StoreFolder } from "./layout.ts";
import { AttachmentStoreRpc } from "./rpc.ts";
import type { Invalidation, StoreFailed } from "./store.ts";

export const layerAttachmentStoreHandlers = (
  folder: StoreFolder,
  openElsewhere?: Effect.Effect<ReadonlySet<string>, StoreFailed>,
  invalidate?: Invalidation,
) =>
  AttachmentStoreRpc.toLayer(
    Effect.map(makeFileStore(folder, openElsewhere), (store) => {
      if (invalidate) store.invalidations.add(invalidate);
      return AttachmentStoreRpc.of({
        Invalidate: ({ file, check }) => store.invalidate(file, check),
        Find: ({ attachmentKey }) =>
          Effect.map(store.find(attachmentKey), (found) =>
            Option.getOrNull(found),
          ),
        Open: ({ file, owner }, { client }) =>
          client.id === 0
            ? store.open(file, owner)
            : Effect.acquireUseRelease(
                store.open(file, owner),
                Effect.succeed,
                () => store.close(file),
              ),
        Read: ({ file, offset, length }) =>
          Effect.map(store.read(file, offset, length), (bytes) =>
            Option.getOrNull(bytes),
          ),
        Write: ({ file, offset, bytes }) => store.write(file, offset, bytes),
        Close: ({ file }, { client }) =>
          client.id === 0 ? store.close(file) : Effect.void,
        Drop: ({ file, corrupt }) =>
          store.drop(file, corrupt ? "corrupt" : undefined),
        Evict: ({ goal, open }) => store.evict(goal, { open }),
        SetKept: ({ indexedKey, kept }) => store.setKept(indexedKey, kept),
        KeptItems: () => store.keptItems,
        Usage: () => store.usage,
        Holdings: () => store.holdings,
        Begin: ({ file, owner }) => store.begin(file, owner),
        Stage: ({ part, offset, bytes }) => store.stage(part, offset, bytes),
        Commit: ({ part }) => store.commit(part),
        Discard: ({ part }) => store.discard(part),
      });
    }),
  );
