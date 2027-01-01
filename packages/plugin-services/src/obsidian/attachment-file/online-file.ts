import type {
  FileIdentity,
  Md5,
  RangedSource,
} from "#worker/attachment-file/source.ts";
import type { FileOwner } from "#worker/attachment-file/store.ts";
import { Effect, Option } from "effect";

import { isItemKey } from "@zotlit/zotero-types/keys";

import { FileSync } from "./file-sync.ts";

import { writeWholeFile } from "#core/attachment-file/keep.ts";
import { storeBackedSource } from "#core/attachment-file/stored-source.ts";
import {
  matchesLibrary,
  SourceReadFailed,
} from "#worker/attachment-file/source.ts";
import {
  AttachmentStore,
  presentBytes,
} from "#worker/attachment-file/store.ts";

const noRange = Effect.fail(
  SourceReadFailed.make({
    reason: "gone",
    message: "The stored file is no longer complete",
  }),
);

export const openOnlineFile = Effect.fn("FileSync.openOnlineFile")(function* ({
  owner,
  groupID,
  named,
}: {
  readonly owner: FileOwner;
  readonly groupID: number | null;
  readonly named: { readonly md5: Md5; readonly size: number | null } | null;
}) {
  if (!named)
    return { kind: "unavailable", reason: { kind: "no-version" } } as const;
  if (!isItemKey(owner.attachmentKey) || !isItemKey(owner.itemKey))
    return { kind: "unavailable", reason: { kind: "not-in-source" } } as const;
  const store = yield* AttachmentStore;
  const pin = (file: FileIdentity) =>
    Effect.acquireRelease(store.open(file, owner), () =>
      Effect.ignore(store.close(file)),
    );
  const held = yield* store.find(owner.attachmentKey);
  if (Option.isSome(held) && matchesLibrary(held.value.file, named)) {
    const { file } = held.value;
    const presence = yield* pin(file);
    if (presentBytes(presence) === file.size) {
      const source = yield* storeBackedSource({
        store,
        file,
        presence,
        network: noRange,
      });
      return { kind: "file", source } as const;
    }
  }
  const sync = yield* FileSync;
  const choice = yield* sync.resolve(groupID === null ? "my-library" : "group");
  if (choice.kind !== "source")
    return { kind: "unavailable", reason: choice } as const;
  const need = yield* choice.source.need;
  if (need) return { kind: "unavailable", reason: need } as const;
  const found = yield* choice.source.locate({
    key: owner.attachmentKey,
    groupID,
  });
  if (found.kind === "unavailable") return found;
  const { source } = found;
  if (!matchesLibrary(source, named))
    return { kind: "unavailable", reason: { kind: "file-changed" } } as const;
  const file = { md5: source.md5, size: source.size };
  if (source.kind === "whole")
    yield* writeWholeFile({ store, source, owner, reuse: true });
  const presence = yield* pin(file);
  const network: Effect.Effect<RangedSource, SourceReadFailed> =
    source.kind === "ranged" ? Effect.succeed(source) : noRange;
  return {
    kind: "file",
    source: yield* storeBackedSource({ store, file, presence, network }),
  } as const;
});
