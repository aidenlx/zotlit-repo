import type { MemoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Equal, Option, Random, Schema } from "effect";

import { makeFileStore } from "./file-store.ts";
import type { StoreFolder } from "./layout.ts";
import { encodeHead, encodeRange } from "./layout.ts";
import { Md5 } from "./source.ts";
import type { AttachmentStore } from "./store.ts";

import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";

type Store = AttachmentStore["Service"];
const size = 8;
const file = (id: string) => ({
  md5: Schema.decodeSync(Md5)(id.repeat(32)),
  size,
});
const shared = file("a");
const partial = file("b");
const other = file("c");
const owner = (id: string) => ({
  attachmentKey: `${id.repeat(4)}2345`,
  itemKey: `I${id.repeat(3)}2345`,
  name: `${id}.pdf`,
});
const a = owner("A");
const b = owner("B");
const c = owner("C");
const d = owner("D");
const bytes = (pdf: typeof shared) =>
  Uint8Array.from({ length: size }, (_, i) => pdf.md5.charCodeAt(0) + i);

const put = Effect.fnUntraced(function* (
  folder: StoreFolder,
  name: string,
  data: Uint8Array,
) {
  const opened = yield* folder.open(name, "create");
  const handle = Option.getOrThrow(opened);
  handle.write(data, { at: 0 });
  handle.truncate(data.length);
  handle.close();
});

const released = Effect.fnUntraced(function* (
  folder: StoreFolder,
  attachment: typeof a,
  pdf: typeof shared,
) {
  yield* put(folder, pdf.md5, bytes(pdf));
  yield* put(folder, `${pdf.md5}.head`, encodeHead({ size, openedAt: 1 }));
  yield* put(folder, `${pdf.md5}.ranges`, encodeRange({ start: 0, end: size }));
  yield* put(
    folder,
    `${attachment.attachmentKey}.owner`,
    new TextEncoder().encode(
      `${pdf.md5}${attachment.itemKey}${attachment.name}\n`,
    ),
  );
});

const download = Effect.fnUntraced(function* (
  store: Store,
  attachment: typeof a,
  pdf: typeof shared,
) {
  yield* store.open(pdf, attachment);
  yield* store.write(pdf, 0, bytes(pdf));
  yield* store.close(pdf);
});

function disk(base: MemoryStoreFolder) {
  const crashes: MemoryStoreFolder[] = [];
  // Waiting again without changing the disk gives the same restart state.
  const checkpoint = () => {
    crashes.push(base.restart());
  };
  const faults = { cap: Infinity, interrupt: false };
  const folder: StoreFolder = {
    ...base,
    open: (name, mode) =>
      Effect.map(
        base.open(name, mode),
        Option.map((handle) => {
          if (mode === "create") checkpoint();
          let changed = false;
          return {
            ...handle,
            read: (data, options) =>
              handle.read(data.subarray(0, faults.cap), options),
            write: (data, options) => {
              changed = true;
              if (
                faults.interrupt &&
                (name === "owners" || name === "owners.tmp")
              ) {
                handle.write(data.subarray(0, 1), options);
                throw new Error("Inventory write interrupted");
              }
              return handle.write(data.subarray(0, faults.cap), options);
            },
            flush: () => {
              handle.flush();
              if (changed) checkpoint();
              changed = false;
            },
            close: () => {
              handle.close();
              if (changed) checkpoint();
            },
          };
        }),
      ),
    remove: (name) => Effect.map(base.remove(name), () => checkpoint()),
    move: (from, to) => Effect.map(base.move(from, to), () => checkpoint()),
  };
  return { folder, crashes, faults };
}

it.effect(
  "protects a shared legacy PDF when a kept item has no record until it reopens",
  () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      yield* released(folder, a, shared);
      yield* released(folder, b, shared);
      yield* folder.remove(`${a.attachmentKey}.owner`);
      const store = yield* makeFileStore(folder);
      yield* store.open(shared, { ...b, name: "renamed.pdf" });
      yield* store.close(shared);
      const restarted = yield* makeFileStore(folder);
      const fit = restarted.evict(
        { kind: "fit", limit: 0 },
        { keptItems: [a.itemKey], open: [] },
      );
      const blocked = yield* fit;
      expect(blocked).toMatchObject({
        freed: 0,
        usage: { repairNeeded: true },
      });
      yield* restarted.open(shared, a);
      yield* restarted.close(shared);
      yield* download(restarted, d, other);
      const after = yield* fit;
      const read = yield* restarted.read(shared, 0, size);
      expect(after.freed).toBe(size);
      expect(read).toEqual(Option.some(bytes(shared)));
    }),
);

const operations = [
  "keep",
  "unkeep",
  "download",
  "short",
  "fail",
  "restart",
  "drop",
  "fit",
  "replace",
  "tear",
  "lose",
  "upgrade PDF",
  "pending PDF",
] as const;

it.effect.each(Array.from({ length: 128 }, (_, i) => 1394 + i))(
  "keeps the last complete copy across store operations and crashes (seed %i)",
  (seed) =>
    Effect.gen(function* () {
      const base = memoryStoreFolder();
      const { folder, crashes, faults } = disk(base);
      const kept = new Map([[a, shared]]);
      const guard = () => ({
        keptItems: Array.from(kept.keys(), (key) => key.itemKey),
        open: [],
      });
      const trace: string[] = [];
      const failures = new Map<string, string>();
      const check = (ok: boolean, reason: string) => {
        if (!ok && !failures.has(reason))
          failures.set(reason, trace.join(" → "));
      };
      const readable = Effect.fnUntraced(function* (
        store: Store,
        previous: typeof kept = kept,
      ) {
        const suffix = previous === kept ? "" : " after crash";
        for (const [key, pdf] of previous) {
          if (!kept.has(key)) continue;
          const found = yield* store.find(key.attachmentKey);
          check(
            Option.isSome(found) && found.value.file.md5 === pdf.md5,
            `lost lookup ${key.name}${suffix}`,
          );
          const read = yield* store.read(pdf, 0, size);
          check(
            Equal.equals(read, Option.some(bytes(pdf))),
            `lost bytes ${key.name}${suffix}`,
          );
        }
      });
      const checkCrashes = Effect.fnUntraced(function* (before: typeof kept) {
        crashes.push(base.restart());
        for (const crash of crashes.splice(0)) {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const restarted = yield* makeFileStore(crash);
              yield* restarted.evict({ kind: "fit", limit: 0 }, guard());
              yield* readable(restarted, before);
            }),
          );
        }
      });
      const upgrade = yield* Random.nextBoolean;
      if (upgrade) {
        trace.push("upgrade");
        yield* released(base, a, shared);
        yield* released(base, d, other);
      }
      let store = yield* makeFileStore(folder);
      if (upgrade) {
        const fit = yield* store.evict(
          { kind: "fit", limit: yield* Random.nextIntBetween(0, size - 1) },
          guard(),
        );
        check(fit.freed === size, "upgrade blocked eviction");
        yield* readable(store);
      } else {
        yield* download(store, a, shared);
        crashes.length = 0;
      }
      yield* download(store, b, shared);
      yield* store.open(partial, c);
      yield* store.write(partial, 0, bytes(partial).slice(0, 2));
      yield* store.close(partial);
      yield* store.usage(guard().keptItems);
      yield* checkCrashes(new Map(kept));
      const ownerA = `${a.attachmentKey}.owner`;
      for (let step = 0; step < 16; step++) {
        const op = yield* Random.choice(
          step === 0
            ? (["replace", "lose", "tear", "restart"] as const)
            : step === 1
              ? (["fit", "drop", "fail", "upgrade PDF"] as const)
              : operations,
        );
        trace.push(op);
        const before = new Map(kept);
        switch (op) {
          case "keep": {
            const key = yield* Random.choice([a, d] as const);
            const pdf = key === a ? shared : other;
            yield* download(store, key, pdf);
            kept.set(key, pdf);
            break;
          }
          case "unkeep": {
            const key = yield* Random.choice([a, d] as const);
            kept.delete(key);
            break;
          }
          case "download":
          case "short": {
            if (op === "short")
              faults.cap = yield* Random.nextIntBetween(1, size - 1);
            yield* download(store, d, other);
            const read = yield* store.read(other, 0, size);
            check(
              Equal.equals(read, Option.some(bytes(other))),
              "short transfer",
            );
            faults.cap = Infinity;
            break;
          }
          case "fail": {
            faults.interrupt = true;
            const result = yield* Effect.result(
              store.open(other, { ...d, name: `${step}.pdf` }),
            );
            faults.interrupt = false;
            if (result._tag === "Success") yield* store.close(other);
            check(result._tag === "Failure", "write failure hidden");
            break;
          }
          case "restart":
            store = yield* makeFileStore(folder);
            break;
          case "drop":
            store = yield* makeFileStore(folder);
            yield* store.evict({ kind: "fit", limit: 0 }, guard());
            yield* readable(store);
            yield* store.drop(partial);
            break;
          case "fit": {
            const limit = yield* Random.nextIntBetween(0, size);
            yield* store.evict({ kind: "fit", limit }, guard());
            break;
          }
          case "pending PDF":
            if (kept.has(a) && base.contents(partial.md5)?.length === 2) {
              yield* store.open(partial, a);
              yield* store.close(partial);
            }
            break;
          case "upgrade PDF":
            yield* download(store, b, other);
            break;
          case "replace":
          case "tear":
          case "lose": {
            const copy = base.contents(`${c.attachmentKey}.owner`);
            if ((base.contents(ownerA)?.length ?? 0) === 0 || !copy) break;
            if (op === "replace") yield* put(base, ownerA, copy);
            else if (op === "tear") base.tear(ownerA, 1);
            else yield* base.remove(ownerA);
            const usage = yield* store.usage(guard().keptItems);
            check(usage.repairNeeded === true, "damage hidden after count");
            if (kept.has(a)) {
              check(usage.kept >= size, "wrong kept total");
              check(
                (yield* store.holdings).some(
                  (h) =>
                    h.attachmentKey === a.attachmentKey &&
                    h.itemKey === a.itemKey &&
                    h.whole,
                ),
                "lost holding",
              );
            }
            break;
          }
        }
        yield* readable(store);
        yield* checkCrashes(before);
      }
      trace.push("restart", "fit 0");
      store = yield* makeFileStore(folder);
      yield* store.evict({ kind: "fit", limit: 0 }, guard());
      yield* readable(store);
      if ((base.contents("owners")?.length ?? 0) > 0) {
        base.tear("owners", 1);
        check(
          (yield* store.usage(guard().keptItems)).repairNeeded === true,
          "torn inventory hidden",
        );
      }
      expect(Object.fromEntries(failures)).toEqual({});
    }).pipe(Random.withSeed(seed)),
);
