// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Effect, Option, PubSub, Schema } from "effect";
import { createHash } from "node:crypto";
import { afterEach, vi } from "vitest";

import { memoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import {
  directPreview,
  storeBackedSource,
  watchFile,
} from "@zotlit/plugin-services/core/attachment-file/stored-source.ts";
import { makeFileStore } from "@zotlit/plugin-services/worker/attachment-file/file-store.ts";
import {
  encodeHead,
  entryName,
} from "@zotlit/plugin-services/worker/attachment-file/layout.ts";
import type { RangedSource } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import {
  Md5,
  SourceReadFailed,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";

import { serveR2 } from "./__fixtures__/file-sources.ts";
import {
  ITEM,
  FIRST,
  LATER,
  ITEM_ID,
  pdf,
  currentFile,
  fileOf,
  keepWith,
  keepToEnd,
  until,
} from "./__fixtures__/keep-stand.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const BYTES = Uint8Array.from({ length: 256 }, (_, i) => (i * 7 + 3) & 255);
const IDENTITY = {
  md5: Schema.decodeSync(Md5)(createHash("md5").update(BYTES).digest("hex")),
  size: BYTES.length,
};
const OWNER = {
  attachmentKey: "ABCD2345",
  itemKey: "WXYZ6789",
  name: "A.pdf",
};

it.effect.each([
  "source retry",
  "transient failure",
  "worker takeover",
  "identity change",
  "key replacement",
  "row removal",
  "inventory removal",
  "header damage",
] as const)("holds the file identity across %s", (transition) =>
  Effect.gen(function* () {
    if (transition === "source retry") {
      const store = yield* makeFileStore(memoryStoreFolder());
      const presence = yield* store.open(IDENTITY, OWNER);
      const net: {
        bytes: Uint8Array;
        failWith: SourceReadFailed["reason"] | null;
        source: Effect.Effect<RangedSource, SourceReadFailed>;
      } = {
        bytes: BYTES,
        failWith: null,
        source: Effect.sync(() => ({
          kind: "ranged" as const,
          ...IDENTITY,
          read: (offset, length) =>
            Effect.suspend(() => {
              if (net.failWith)
                return Effect.fail(
                  SourceReadFailed.make({
                    reason: net.failWith,
                    message: "offline",
                  }),
                );
              return Effect.succeed(net.bytes.slice(offset, offset + length));
            }),
        })),
      };
      const view = yield* storeBackedSource({
        store,
        file: IDENTITY,
        presence,
        network: net.source,
      });
      let closed = 0;
      view.onInvalidated(() => closed++);
      watchFile(store, IDENTITY)(() => closed++);
      yield* view.read(0, 64);
      net.failWith = "offline";
      yield* Effect.flip(view.read(192, 64));
      net.failWith = null;
      net.bytes = BYTES.slice().fill(177);
      yield* view.read(192, 64);
      const failure = yield* Effect.flip(view.read(64, 128));
      expect(failure.mismatch).toBe("digest");
      expect(closed).toBe(2);
      return;
    }
    if (transition === "transient failure") {
      const store = yield* makeFileStore(memoryStoreFolder());
      let calls = 0;
      const source = directPreview(store, {
        kind: "ranged",
        ...IDENTITY,
        read: (offset, length) =>
          ++calls === 1
            ? Effect.fail(
                SourceReadFailed.make({ reason: "failed", message: "503" }),
              )
            : Effect.succeed(BYTES.slice(offset, offset + length)),
      });
      const checks: unknown[] = [];
      store.invalidations.add((_, check) => checks.push(check));
      let closed = 0;
      source.onInvalidated(() => closed++);
      watchFile(store, IDENTITY)(() => closed++);
      const failure = yield* Effect.flip(source.read(0, 16));
      expect(failure.reason).toBe("failed");
      const retry = yield* source.read(0, 16);
      expect(retry).toEqual(BYTES.slice(0, 16));
      expect({ closed, checks }).toEqual({ closed: 0, checks: [] });
      return;
    }
    if (transition === "worker takeover") {
      const folder = memoryStoreFolder();
      yield* Effect.scoped(
        Effect.flatMap(makeFileStore(folder), (store) =>
          Effect.gen(function* () {
            yield* store.open(IDENTITY, OWNER);
            yield* store.write(IDENTITY, 0, BYTES);
            yield* store.close(IDENTITY);
          }),
        ),
      );
      const found = yield* Effect.scoped(
        Effect.flatMap(makeFileStore(folder), (store) =>
          store.find(OWNER.attachmentKey),
        ),
      );
      expect(Option.getOrThrow(found).file).toEqual(IDENTITY);
      const held = yield* Effect.scoped(
        Effect.flatMap(makeFileStore(folder), (store) => store.holdings),
      );
      expect(held).toMatchObject([
        {
          attachmentKey: OWNER.attachmentKey,
          itemKey: OWNER.itemKey,
          ...IDENTITY,
          check: { _tag: "Verified" },
        },
      ]);
      return;
    }
    if (transition === "header damage") {
      serveR2(fileOf);
      const t = yield* keepWith({ current: [FIRST] });
      yield* keepToEnd(t, ITEM, "download");
      const found = yield* t.store.find(FIRST);
      const { file } = Option.getOrThrow(found);
      let closed = 0;
      watchFile(t.store, file)(() => closed++);
      const events: unknown[] = [];
      t.store.invalidations.add((reported, check) =>
        events.push({ file: reported, check }),
      );
      const opened = yield* t.folder.open(
        entryName({ kind: "head", md5: file.md5 }),
        "existing",
      );
      const head = Option.getOrThrow(opened);
      head.write(encodeHead({ size: file.size + 1, openedAt: 1 }), { at: 0 });
      head.flush();
      head.close();
      const rows = yield* t.store.holdings;
      const rejected = { _tag: "Rejected", reason: "size" };
      expect(rows).toMatchObject([{ ...file, check: rejected }]);
      expect(closed).toBe(1);
      expect(events).toContainEqual({ file, check: rejected });
      return;
    }
    serveR2(fileOf);
    let removed = false;
    const t = yield* keepWith({
      current: [FIRST],
      store: (store) =>
        transition === "inventory removal"
          ? {
              ...store,
              holdings: store.holdings.pipe(
                Effect.map((rows) => (removed ? [] : rows)),
              ),
            }
          : store,
    });
    yield* keepToEnd(t, ITEM, "download");
    const found = yield* t.store.find(FIRST);
    const { file } = Option.getOrThrow(found);
    let closed = 0;
    watchFile(t.store, file)(() => closed++);
    const events: unknown[] = [];
    t.store.invalidations.add((_, check) => events.push(check));
    if (transition === "identity change")
      t.library.files.set(FIRST, {
        md5: file.md5,
        size: file.size + 1,
        mtime: 2,
      });
    else if (transition === "inventory removal") removed = true;
    else if (transition === "row removal") {
      t.library.files.delete(FIRST);
      t.library.attachments.set(ITEM_ID, []);
    } else {
      t.library.files.delete(FIRST);
      t.library.files.set(LATER, currentFile(LATER));
      t.library.attachments.set(ITEM_ID, [pdf(LATER)]);
    }
    yield* PubSub.publish(t.events, { _tag: "changed" });
    yield* until(() => expect(closed).toBe(1));
    expect(events).toContainEqual({ _tag: "Superseded" });
  }),
);
