import type { FileSyncSource } from "#core/attachment-file/file-sync.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";

import { FileSync, layerFileSync } from "./file-sync.ts";
import { openOnlineFile } from "./online-file.ts";

import { fileFor } from "#__fixtures__/attachment-file.ts";
import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { makeFileStore } from "#worker/attachment-file/file-store.ts";
import { downloadOfBytes } from "#worker/attachment-file/source.ts";
import { AttachmentStore } from "#worker/attachment-file/store.ts";

const owner = { attachmentKey: "ABCD2345", itemKey: "WXYZ6789", name: "A.pdf" };
const bytes = Uint8Array.of(1, 2, 3, 4, 5);
const file = fileFor(bytes);
const other = fileFor(Uint8Array.of(6, 7, 8, 9, 0));
const withSource = (...sources: FileSyncSource[]) =>
  layerFileSync(Effect.succeed(sources)).pipe(
    Layer.provide([
      testNotifier().layer,
      layerDeviceStorageFrom(new MemoryDeviceStorage()),
    ]),
  );
const open = (named: typeof file | null) =>
  openOnlineFile({ owner, groupID: null, named });

it.effect(
  "reuses a verified whole file offline, and refuses a stale or unnamed version",
  () =>
    Effect.gen(function* () {
      let requests = 0;
      const layer = withSource({
        id: "zotero-storage",
        shape: "whole",
        need: Effect.succeed(null),
        locate: () =>
          Effect.sync(() => {
            requests++;
            return {
              kind: "file" as const,
              name: owner.name,
              source: {
                ...file,
                kind: "whole" as const,
                download: downloadOfBytes(Effect.succeed(bytes)),
              },
            };
          }),
      });
      const store = yield* makeFileStore(memoryStoreFolder());
      const read = (named: typeof file | null) =>
        Effect.scoped(
          Effect.gen(function* () {
            const answer = yield* open(named);
            return answer.kind === "file"
              ? yield* answer.source.read(1, 3)
              : answer.reason.kind;
          }),
        ).pipe(
          Effect.provideService(AttachmentStore, store),
          Effect.provide(layer),
        );
      const unnamed = yield* read(null);
      expect(unnamed).toBe("no-version");
      expect(requests).toBe(0);
      const cold = yield* read(file);
      expect(cold).toEqual(bytes.slice(1, 4));
      const warm = yield* read(file);
      expect(warm).toEqual(bytes.slice(1, 4));
      expect(requests).toBe(1);
      const stale = yield* read(other);
      expect(stale).toBe("file-changed");
    }),
);

it.effect(
  "reads Cloud ranges on demand and reuses the file after verification",
  () =>
    Effect.gen(function* () {
      const reads: number[][] = [];
      const source = {
        ...file,
        kind: "ranged" as const,
        read: (offset: number, length: number) =>
          Effect.sync(() => {
            reads.push([offset, length]);
            return bytes.slice(offset, offset + length);
          }),
      };
      const layer = withSource({
        id: "zotlit-cloud",
        shape: "ranged",
        need: Effect.succeed(null),
        planEnded: Effect.succeed(false),
        network: () => Effect.succeed(source),
        locate: () =>
          Effect.succeed({ kind: "file", name: owner.name, source }),
      });
      const store = yield* makeFileStore(memoryStoreFolder());
      const answer = yield* open(file).pipe(
        Effect.provideService(AttachmentStore, store),
        Effect.provide(layer),
      );
      if (answer.kind !== "file") return expect.fail("no online file");
      const first = yield* answer.source.read(0, 2);
      yield* answer.source.idle;
      const second = yield* answer.source.read(2, 3);
      yield* answer.source.idle;
      const verified = yield* answer.source.read(1, 3);
      expect({ first, second, verified, reads }).toEqual({
        first: bytes.slice(0, 2),
        second: bytes.slice(2),
        verified: bytes.slice(1, 4),
        reads: [
          [0, 2],
          [2, 3],
        ],
      });
    }),
);

it.effect(
  "uses Zotero Storage for a group even when My Library uses WebDAV",
  () =>
    Effect.gen(function* () {
      const store = yield* makeFileStore(memoryStoreFolder());
      const calls: unknown[] = [];
      const provider = (id: "zotero-storage" | "webdav"): FileSyncSource => ({
        id,
        shape: "whole",
        need: Effect.succeed(null),
        locate: (ref) =>
          Effect.sync(() => {
            calls.push({ id, ...ref });
            return {
              kind: "file" as const,
              name: owner.name,
              source: {
                ...file,
                kind: "whole" as const,
                download: downloadOfBytes(Effect.succeed(bytes)),
              },
            };
          }),
      });
      const data = yield* Effect.gen(function* () {
        yield* (yield* FileSync).choose("webdav");
        const answer = yield* openOnlineFile({
          owner,
          groupID: 42,
          named: file,
        });
        if (answer.kind !== "file")
          return expect.fail("group file unavailable");
        return yield* answer.source.read(0, bytes.length);
      }).pipe(
        Effect.provideService(AttachmentStore, store),
        Effect.provide(
          withSource(provider("webdav"), provider("zotero-storage")),
        ),
      );
      expect(data).toEqual(bytes);
      expect(calls).toEqual([
        { id: "zotero-storage", key: owner.attachmentKey, groupID: 42 },
      ]);
    }),
);
