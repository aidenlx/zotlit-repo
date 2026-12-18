import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { RpcClient, RpcServer } from "effect/rpc";

import { makeInMemoryRpcProtocols } from "@zotlit/plugin-kernel/worker/effect-rpc-in-process.ts";

import { layerAttachmentStoreHandlers } from "./handlers.ts";
import { AttachmentStoreRpc } from "./rpc.ts";

import { fileIdentity } from "#__fixtures__/attachment-file.ts";
import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { storeOverClient } from "#core/attachment-file/worker-host.ts";

const owner = {
  attachmentKey: "ABCD2345",
  itemKey: "WXYZ6789",
  name: "Paper.pdf",
};
const bytes = Uint8Array.from({ length: 32 }, (_, i) => i + 1);

const file = fileIdentity(bytes);

const inProcessStore = Effect.gen(function* () {
  const protocols = yield* makeInMemoryRpcProtocols;
  const handlers = yield* Layer.build(
    layerAttachmentStoreHandlers(memoryStoreFolder()),
  );
  yield* RpcServer.make(AttachmentStoreRpc).pipe(
    Effect.provideContext(handlers),
    Effect.provideService(RpcServer.Protocol, protocols.server),
    Effect.forkScoped,
  );
  const client = yield* RpcClient.make(AttachmentStoreRpc).pipe(
    Effect.provideService(RpcClient.Protocol, protocols.client),
  );
  return storeOverClient(Effect.succeed(client));
});

describe("the attachment store over RPC", () => {
  it.effect("drops a complete file only on a confirmed digest mismatch", () =>
    Effect.gen(function* () {
      const store = yield* inProcessStore;
      yield* store.open(file, owner);
      yield* store.write(file, 0, bytes);
      yield* store.drop(file);
      const retained = yield* store.read(file, 0, bytes.length);
      expect(retained).toEqual(Option.some(bytes));
      yield* store.drop(file, "corrupt");
      const purged = yield* store.find(owner.attachmentKey);
      expect(purged).toEqual(Option.none());
    }),
  );

  it.effect("answers each call of the store as the store does", () =>
    Effect.gen(function* () {
      const store = yield* inProcessStore;
      const before = yield* store.find(owner.attachmentKey);
      const presence = yield* store.open(file, owner);
      const part = yield* store.begin(file, owner);
      yield* store.stage(part, 16, bytes.slice(16));
      const gap = yield* store.read(file, 0, 32);
      yield* store.stage(part, 0, bytes.slice(0, 16));
      yield* store.commit(part);
      const whole = yield* store.read(file, 0, 32);
      const found = yield* store.find(owner.attachmentKey);
      yield* store.setKept(owner.itemKey, true);
      const kept = yield* store.usage;
      const items = yield* store.keptItems;
      expect(items).toEqual([owner.itemKey]);
      yield* store.setKept(owner.itemKey, false);
      const whileOpen = yield* store.evict({ kind: "clear" }, { open: [] });
      yield* store.close(file);
      const evicted = yield* store.evict({ kind: "clear" }, { open: [] });
      yield* store.open(file, owner);
      yield* Effect.flip(store.write(file, 0, bytes.slice(0, 16)));
      yield* store.drop(file);
      const dropped = yield* store.find(owner.attachmentKey);
      expect(before).toEqual(Option.none());
      expect(presence).toEqual([]);
      expect(gap).toEqual(Option.none());
      expect(whole).toEqual(Option.some(bytes));
      expect(found).toEqual(Option.some({ file, owner }));
      expect(kept).toEqual({ kept: 32, notKept: 0 });
      expect(whileOpen.freed).toBe(0);
      expect(evicted).toEqual({
        freed: 32,
        files: 1,
        usage: { kept: 0, notKept: 0 },
      });
      expect(dropped).toEqual(Option.none());
    }),
  );

  it.effect(
    "writes a whole download into a part that no read sees until its commit, and a discard removes a part",
    () =>
      Effect.gen(function* () {
        const store = yield* inProcessStore;
        yield* store.open(file, owner);
        yield* store.close(file);
        const part = yield* store.begin(file, owner);
        yield* store.stage(part, 0, bytes);
        const staged = yield* store.read(file, 0, 32);
        yield* store.setKept(owner.itemKey, true);
        const counted = yield* store.usage;
        yield* store.commit(part);
        const committed = yield* store.read(file, 0, 32);
        const other = yield* store.begin(file, owner);
        yield* store.stage(other, 0, bytes.slice(0, 16));
        yield* store.discard(other);
        const after = yield* store.usage;
        expect({ staged, counted, committed, after }).toEqual({
          staged: Option.none(),
          counted: { kept: 32, notKept: 0 },
          committed: Option.some(bytes),
          after: { kept: 32, notKept: 0 },
        });
      }),
  );

  it.effect("fails with StoreFailed for a key that is not a Zotero key", () =>
    Effect.gen(function* () {
      const store = yield* inProcessStore;
      const error = yield* Effect.flip(store.find("../ABCD2345"));
      expect(error._tag).toBe("StoreFailed");
    }),
  );
});
