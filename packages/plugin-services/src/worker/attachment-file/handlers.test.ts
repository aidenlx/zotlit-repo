import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema } from "effect";
import { RpcClient, RpcServer } from "effect/rpc";

import { makeInMemoryRpcProtocols } from "@zotlit/plugin-kernel/worker/effect-rpc-in-process.ts";

import { layerAttachmentStoreHandlers } from "./handlers.ts";
import { AttachmentStoreRpc } from "./rpc.ts";
import { Md5 } from "./source.ts";

import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { storeOverClient } from "#core/attachment-file/worker-host.ts";

const file = { md5: Schema.decodeSync(Md5)("e".repeat(32)), size: 32 };
const owner = {
  attachmentKey: "ABCD2345",
  itemKey: "WXYZ6789",
  name: "Paper.pdf",
};
const bytes = Uint8Array.from({ length: 32 }, (_, i) => i + 1);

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
  it.effect("answers each call of the store as the store does", () =>
    Effect.gen(function* () {
      const store = yield* inProcessStore;
      const before = yield* store.find(owner.attachmentKey);
      const presence = yield* store.open(file, owner);
      yield* store.write(file, 16, bytes.slice(16));
      const gap = yield* store.read(file, 0, 32);
      yield* store.write(file, 0, bytes.slice(0, 16));
      const whole = yield* store.read(file, 0, 32);
      const found = yield* store.find(owner.attachmentKey);
      yield* store.keep(owner.itemKey, true);
      const kept = yield* store.usage;
      yield* store.keep(owner.itemKey, false);
      yield* store.evict(0);
      const evicted = yield* store.usage;
      yield* store.open(file, owner);
      yield* store.write(file, 0, bytes);
      yield* store.drop(file);
      const dropped = yield* store.find(owner.attachmentKey);
      expect(before).toEqual(Option.none());
      expect(presence).toEqual([]);
      expect(gap).toEqual(Option.none());
      expect(whole).toEqual(Option.some(bytes));
      expect(found).toEqual(Option.some({ file, owner }));
      expect(kept).toEqual({ kept: 32, notKept: 0 });
      expect(evicted).toEqual({ kept: 0, notKept: 0 });
      expect(dropped).toEqual(Option.none());
    }),
  );

  it.effect("fails with StoreFailed for a key that is not a Zotero key", () =>
    Effect.gen(function* () {
      const store = yield* inProcessStore;
      const error = yield* Effect.flip(store.keep("../kept", true));
      expect(error._tag).toBe("StoreFailed");
    }),
  );
});
