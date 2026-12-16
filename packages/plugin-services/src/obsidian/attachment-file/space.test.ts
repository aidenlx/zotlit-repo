import type { FileIdentity } from "#worker/attachment-file/source.ts";
import type {
  EvictionGoal,
  EvictionGuard,
} from "#worker/attachment-file/store.ts";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import {
  DeviceStorage,
  makeDeviceStorage,
} from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { AttachmentSpaceShape } from "./space.ts";
import {
  AttachmentSpace,
  DEFAULT_SPACE_LIMIT,
  layerAttachmentSpace,
  SPACE_LIMIT_KEY,
} from "./space.ts";

import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { KEPT_ITEMS_KEY } from "#core/attachment-file/keep.ts";
import { makeFileStore } from "#worker/attachment-file/file-store.ts";
import { Md5 } from "#worker/attachment-file/source.ts";
import { AttachmentStore, StoreFailed } from "#worker/attachment-file/store.ts";

const md5 = Schema.decodeSync(Md5);
const SIZE = 64;
const fileA: FileIdentity = { md5: md5("a".repeat(32)), size: SIZE };
const fileB: FileIdentity = { md5: md5("b".repeat(32)), size: SIZE };
const ownerA = {
  attachmentKey: "AAAA2345",
  itemKey: "IAAA2345",
  name: "A.pdf",
};
const ownerB = {
  attachmentKey: "BBBB2345",
  itemKey: "IBBB2345",
  name: "B.pdf",
};

function deviceKeys(initial: Record<string, unknown> = {}) {
  const device = new MemoryDeviceStorage();
  for (const [key, value] of Object.entries(initial))
    device.saveLocalStorage(key, value);
  return { device, storage: makeDeviceStorage(device) };
}

const spaceOf = Effect.map(AttachmentSpace, (space) =>
  Option.getOrThrow(space),
);

const withSpace = <A, E>(
  device: DeviceStorage["Service"],
  open: readonly string[],
  run: (
    space: AttachmentSpaceShape,
    store: AttachmentStore["Service"],
  ) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = yield* makeFileStore(memoryStoreFolder());
      for (const [file, owner] of [
        [fileA, ownerA],
        [fileB, ownerB],
      ] as const) {
        yield* store.open(file, owner);
        yield* store.write(file, 0, new Uint8Array(SIZE).fill(1));
        yield* store.close(file);
      }
      const space = yield* spaceOf.pipe(
        Effect.provide(layerAttachmentSpace(Effect.succeed(open))),
        Effect.provideService(AttachmentStore, store),
        Effect.provideService(DeviceStorage, device),
      );
      return yield* run(space, store);
    }),
  );

const holds = (store: AttachmentStore["Service"], file: FileIdentity) =>
  Effect.map(store.read(file, 0, SIZE), (read) => Option.isSome(read));

describe("the storage of attachment files", () => {
  it.effect(
    "keeps the files of an item that only the device key keeps, as right after a start",
    () =>
      Effect.gen(function* () {
        const { storage } = deviceKeys({ [KEPT_ITEMS_KEY]: [ownerA.itemKey] });
        const [cleared, a, b] = yield* withSpace(storage, [], (space, store) =>
          Effect.all([space.clear, holds(store, fileA), holds(store, fileB)], {
            concurrency: 1,
          }),
        );
        expect(cleared).toEqual({
          freed: SIZE,
          files: 1,
          usage: { kept: SIZE, notKept: 0 },
        });
        expect([a, b]).toEqual([true, false]);
      }),
  );

  it.effect(
    "removes the files of an item once the device key no longer keeps it, as after a cancel",
    () =>
      Effect.gen(function* () {
        const { storage, device } = deviceKeys({
          [KEPT_ITEMS_KEY]: [ownerA.itemKey],
        });
        const [kept, released] = yield* withSpace(storage, [], (space, store) =>
          Effect.gen(function* () {
            yield* space.evict;
            const before = yield* holds(store, fileA);
            device.saveLocalStorage(KEPT_ITEMS_KEY, null);
            yield* space.clear;
            return [before, yield* holds(store, fileA)] as const;
          }),
        );
        expect([kept, released]).toEqual([true, false]);
      }),
  );

  it.effect(
    "removes the files of one item, and leaves the files of other items, of a kept item and of an attachment that a tab shows",
    () =>
      Effect.gen(function* () {
        const { storage } = deviceKeys({ [KEPT_ITEMS_KEY]: [ownerB.itemKey] });
        const [one, a, b] = yield* withSpace(storage, [], (space, store) =>
          Effect.all(
            [
              space.remove(ownerA.itemKey),
              holds(store, fileA),
              holds(store, fileB),
            ],
            { concurrency: 1 },
          ),
        );
        const [kept, keptHeld] = yield* withSpace(storage, [], (space, store) =>
          Effect.all([space.remove(ownerB.itemKey), holds(store, fileB)], {
            concurrency: 1,
          }),
        );
        const [shown, shownHeld] = yield* withSpace(
          deviceKeys().storage,
          [ownerA.attachmentKey],
          (space, store) =>
            Effect.all([space.remove(ownerA.itemKey), holds(store, fileA)], {
              concurrency: 1,
            }),
        );
        expect({
          one: one.freed,
          a,
          b,
          kept: kept.freed,
          keptHeld,
          shown: shown.freed,
          shownHeld,
        }).toEqual({
          one: SIZE,
          a: false,
          b: true,
          kept: 0,
          keptHeld: true,
          shown: 0,
          shownHeld: true,
        });
      }),
  );

  it.effect("leaves the file of an attachment that a tab shows", () =>
    Effect.gen(function* () {
      const { storage } = deviceKeys();
      const [cleared, a, b] = yield* withSpace(
        storage,
        [ownerA.attachmentKey],
        (space, store) =>
          Effect.all([space.clear, holds(store, fileA), holds(store, fileB)], {
            concurrency: 1,
          }),
      );
      expect(cleared).toEqual({
        freed: SIZE,
        files: 1,
        usage: { kept: 0, notKept: SIZE },
      });
      expect([a, b]).toEqual([true, false]);
    }),
  );

  it.effect(
    "shows the space in use after a clear as a new count of the store does",
    () =>
      Effect.gen(function* () {
        const { storage } = deviceKeys({ [KEPT_ITEMS_KEY]: [ownerA.itemKey] });
        const [afterClear, counted] = yield* withSpace(
          storage,
          [],
          (space, store) =>
            Effect.gen(function* () {
              yield* space.clear;
              const shown = yield* space.view;
              return [shown, yield* store.usage([ownerA.itemKey])] as const;
            }),
        );
        expect(afterClear).toEqual({ kind: "read", usage: counted });
        expect(counted).toEqual({ kept: SIZE, notKept: 0 });
      }),
  );

  it.effect(
    "evicts down to the limit of the device key, with the kept set and the open tabs",
    () =>
      Effect.gen(function* () {
        const calls: [EvictionGoal, EvictionGuard][] = [];
        const recording = stubService<AttachmentStore["Service"]>(
          "AttachmentStore",
          {
            evict: (goal, guard) =>
              Effect.sync(() => {
                calls.push([goal, guard]);
                return { freed: 0, files: 0, usage: { kept: 0, notKept: 0 } };
              }),
          },
        );
        const { storage, device } = deviceKeys({
          [KEPT_ITEMS_KEY]: [ownerA.itemKey],
          [SPACE_LIMIT_KEY]: 5e9,
        });
        const limits = yield* Effect.gen(function* () {
          const space = yield* spaceOf;
          yield* space.evict;
          device.saveLocalStorage(SPACE_LIMIT_KEY, 3);
          const fallback = yield* space.limit;
          yield* space.setLimit(1e9);
          return [fallback, device.loadLocalStorage(SPACE_LIMIT_KEY)];
        }).pipe(
          Effect.provide(
            layerAttachmentSpace(Effect.succeed([ownerB.attachmentKey])),
          ),
          Effect.provideService(AttachmentStore, recording),
          Effect.provideService(DeviceStorage, storage),
        );
        const guard = {
          keptItems: [ownerA.itemKey],
          open: [ownerB.attachmentKey],
        };
        expect(calls).toEqual([
          [{ kind: "fit", limit: 5e9 }, guard],
          [{ kind: "fit", limit: 1e9 }, guard],
        ]);
        expect(limits).toEqual([DEFAULT_SPACE_LIMIT, 1e9]);
      }),
  );

  it.effect(
    "shows a store that fails as not available, never as an empty store",
    () =>
      Effect.gen(function* () {
        const failure = StoreFailed.make({
          message: "SecurityError: refused",
          errorName: "SecurityError",
        });
        const failing = stubService<AttachmentStore["Service"]>(
          "AttachmentStore",
          {
            usage: () => Effect.fail(failure),
            evict: () => Effect.fail(failure),
          },
        );
        const { storage } = deviceKeys();
        const [afterRefresh, afterEvict, cleared] = yield* Effect.gen(
          function* () {
            const space = yield* spaceOf;
            yield* space.refresh;
            const refreshed = yield* space.view;
            yield* space.evict;
            const evicted = yield* space.view;
            return [refreshed, evicted, yield* Effect.flip(space.clear)];
          },
        ).pipe(
          Effect.provide(layerAttachmentSpace(Effect.succeed([]))),
          Effect.provideService(AttachmentStore, failing),
          Effect.provideService(DeviceStorage, storage),
        );
        expect(afterRefresh).toEqual({ kind: "unavailable", failure });
        expect(afterEvict).toEqual({ kind: "unavailable", failure });
        expect(cleared).toBe(failure);
      }),
  );

  it.effect("removes nothing when the kept set cannot be read", () =>
    Effect.gen(function* () {
      const unreadable = makeDeviceStorage({
        loadLocalStorage: () => {
          throw new Error("localStorage refused");
        },
        saveLocalStorage: () => {},
        keys: () => [],
      });
      const [error, a, b] = yield* withSpace(unreadable, [], (space, store) =>
        Effect.all(
          [
            Effect.map(Effect.flip(space.clear), (failed) => failed._tag),
            holds(store, fileA),
            holds(store, fileB),
          ],
          { concurrency: 1 },
        ),
      );
      expect([error, a, b]).toEqual(["KeptItemsUnreadable", true, true]);
    }),
  );

  it.effect(
    "removes nothing and says the kept list could not be read when the device key holds a damaged kept set",
    () =>
      Effect.gen(function* () {
        const { storage } = deviceKeys({
          [KEPT_ITEMS_KEY]: [ownerA.itemKey, "not-a-key"],
        });
        const seen = yield* withSpace(storage, [], (space, store) =>
          Effect.gen(function* () {
            yield* space.evict;
            const afterEvict = yield* space.view;
            const cleared = yield* space.clear.pipe(
              Effect.match({
                onFailure: (error) => error._tag,
                onSuccess: ({ freed }) => `freed ${freed}`,
              }),
            );
            yield* space.refresh;
            return {
              afterEvict,
              cleared,
              afterRefresh: yield* space.view,
              a: yield* holds(store, fileA),
              b: yield* holds(store, fileB),
            };
          }),
        );
        expect(seen).toEqual({
          afterEvict: { kind: "kept-unreadable" },
          cleared: "KeptItemsUnreadable",
          afterRefresh: { kind: "kept-unreadable" },
          a: true,
          b: true,
        });
      }),
  );

  it.effect(
    "never removes a file that a source opened after the open tabs were read and before the eviction ran",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* makeFileStore(memoryStoreFolder());
          for (const [file, owner] of [
            [fileA, ownerA],
            [fileB, ownerB],
          ] as const) {
            yield* store.open(file, owner);
            yield* store.write(file, 0, new Uint8Array(SIZE).fill(1));
            yield* store.close(file);
          }
          const { storage } = deviceKeys();
          const tabsThenOpen = store
            .open(fileA, ownerA)
            .pipe(
              cannotFail("An open of the store in memory does not fail"),
              Effect.as([]),
            );
          const space = yield* spaceOf.pipe(
            Effect.provide(layerAttachmentSpace(tabsThenOpen)),
            Effect.provideService(AttachmentStore, store),
            Effect.provideService(DeviceStorage, storage),
          );
          const cleared = yield* space.clear;
          expect({
            freed: cleared.freed,
            a: yield* holds(store, fileA),
            b: yield* holds(store, fileB),
          }).toEqual({ freed: SIZE, a: true, b: false });
        }),
      ),
  );
  it.effect("ends its changes Stream when the layer closes", () =>
    Effect.gen(function* () {
      const { storage } = deviceKeys();
      const store = yield* makeFileStore(memoryStoreFolder());
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        layerAttachmentSpace(Effect.succeed([])).pipe(
          Layer.provide([
            Layer.succeed(AttachmentStore, store),
            Layer.succeed(DeviceStorage, storage),
          ]),
        ),
        scope,
      );
      const space = Option.getOrThrow(Context.get(context, AttachmentSpace));
      const observed = yield* Queue.unbounded<void>();
      const listener = yield* Stream.runForEach(space.changes, () =>
        Queue.offer(observed, undefined),
      ).pipe(Effect.forkChild);
      yield* Queue.take(observed);
      yield* Scope.close(scope, Exit.void);
      yield* Fiber.join(listener);
    }),
  );
});
