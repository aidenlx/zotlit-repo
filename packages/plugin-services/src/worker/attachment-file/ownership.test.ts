import type { MemoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Equal,
  Exit,
  Fiber,
  Option,
  Random,
  Schema,
  Scope,
} from "effect";
import { RpcClient, RpcServer } from "effect/rpc";
import { createHash } from "node:crypto";

import { makeInMemoryRpcProtocols } from "@zotlit/plugin-kernel/worker/effect-rpc-in-process.ts";

import { makeFileStore, storeFailed } from "./file-store.ts";
import { serveFolder } from "./folder-owner.ts";
import type { StoreFolder } from "./layout.ts";
import { entryName } from "./layout.ts";
import { AttachmentStoreRpc } from "./rpc.ts";
import { Md5 } from "./source.ts";
import type { AttachmentStore, StoreFailed } from "./store.ts";
import { presenceOf } from "./store.ts";

import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { fillFile, storedPresence } from "#core/attachment-file/keep.ts";
import { storeBackedSource } from "#core/attachment-file/stored-source.ts";
import { storeOverClient } from "#core/attachment-file/worker-host.ts";

type Store = AttachmentStore["Service"];
const size = 8;
const file = (id: string) => {
  const bytes = Uint8Array.from(
    { length: size },
    (_, i) => id.charCodeAt(0) + i,
  );
  const md5 = Schema.decodeSync(Md5)(
    createHash("md5").update(bytes).digest("hex"),
  );
  return { md5, size, bytes };
};
const dataName = (pdf: typeof shared) =>
  entryName({ kind: "data", md5: pdf.md5 });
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
const e = owner("E");
const disposable = owner("F");
const unkept = file("f");
const bytes = (pdf: typeof shared) => pdf.bytes.slice();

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

const download = (store: Store, attachment: typeof a, pdf: typeof shared) =>
  Effect.acquireUseRelease(
    store.open(pdf, attachment),
    () => store.write(pdf, 0, bytes(pdf)),
    () => store.close(pdf),
  );

function disk(base: MemoryStoreFolder) {
  const crashes: MemoryStoreFolder[] = [];
  const checkpoint = () => {
    crashes.push(base.snapshotAfterCrash());
  };
  const faults = {
    failAt: Infinity,
    compete: false,
    cap: Infinity,
    quota: Infinity,
    interrupt: false,
    read: "",
    write: "",
  };
  const mutate = () => {
    if (--faults.failAt === 0) throw new Error("Mutation refused");
  };
  const change = (action: Effect.Effect<void, StoreFailed>) =>
    Effect.try({ try: mutate, catch: storeFailed }).pipe(
      Effect.andThen(action),
      Effect.tap(() =>
        Effect.sync(() => {
          if (faults.compete) faults.quota = base.bytes();
          checkpoint();
        }),
      ),
    );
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
            read: (data, options) => {
              if (name === faults.read) throw new Error("Read failed");
              return handle.read(data.subarray(0, faults.cap), options);
            },
            write: (data, options) => {
              mutate();
              if (
                name === faults.write ||
                (faults.write === ".part" && name.endsWith(".part"))
              )
                throw new Error("Write failed");
              const growth = Math.max(
                0,
                options.at + data.length - handle.getSize(),
              );
              if (base.bytes() + growth > faults.quota)
                throw new DOMException("Full", "QuotaExceededError");
              changed = true;
              if (
                faults.interrupt &&
                (name === "owners" ||
                  name === "owners.tmp" ||
                  name === "buffer")
              ) {
                handle.write(data.subarray(0, 1), options);
                throw new Error("Inventory write interrupted");
              }
              return handle.write(data.subarray(0, faults.cap), options);
            },
            truncate: (size) => {
              mutate();
              if (base.bytes() + size - handle.getSize() > faults.quota)
                throw new DOMException("Full", "QuotaExceededError");
              handle.truncate(size);
            },
            flush: () => {
              mutate();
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
    remove: (name) => change(base.remove(name)),
    move: (from, to) => change(base.move(from, to)),
  };
  return { folder, crashes, faults };
}

const operations = [
  "keep",
  "unkeep",
  "download",
  "short",
  "fail",
  "restart",
  "drop",
  "fit",
  "read failure",
  "extra owner",
  "upgrade PDF",
  "pending PDF",
] as const;

it.effect.each(Array.from({ length: 2048 }, (_, i) => 9100 + i))(
  "keeps the last complete copy across store operations and crashes (seed %i)",
  (seed) =>
    Effect.gen(function* () {
      const base = memoryStoreFolder();
      const { folder, crashes, faults } = disk(base);
      const kept = new Map<typeof a, typeof shared | null>([[a, shared]]);
      const guard = { open: [] };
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
        const saved = yield* store.keptItems;
        if (previous === kept)
          check(
            Equal.equals(
              new Set(saved),
              new Set(Array.from(kept.keys(), (key) => key.itemKey)),
            ),
            "wrong kept set",
          );
        for (const [key, pdf] of previous) {
          if (!kept.has(key) || pdf === null) continue;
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
        for (const crash of crashes.splice(0)) {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const restarted = yield* makeFileStore(crash);
              yield* restarted.evict({ kind: "fit", limit: 0 }, guard);
              yield* readable(restarted, before);
            }),
          );
        }
        const snapshot = base.snapshotAfterCrash();
        const full = disk(snapshot);

        const goal = yield* Random.choice([
          { kind: "clear" },
          { kind: "fit", limit: 0 },
          { kind: "item", itemKey: disposable.itemKey },
        ] as const);
        const seeded = yield* makeFileStore(snapshot);
        yield* download(seeded, disposable, unkept);
        full.faults.quota = snapshot.bytes();
        const restarted = yield* makeFileStore(full.folder);
        const removed = yield* restarted.evict(goal, guard);
        check(
          !snapshot.contents(dataName(unkept)),
          "item remained in full store",
        );
        if (goal.kind !== "item")
          check(removed.usage.notKept === 0, "full store did not clear");
        else check(removed.freed === size, "wrong item removed");
        const reopened = yield* makeFileStore(full.folder);
        const fit = yield* reopened.evict({ kind: "fit", limit: 0 }, guard);
        check(fit.usage.notKept === 0, "full store did not fit after restart");
        yield* readable(reopened);
      });
      const counting = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      let store = yield* makeFileStore({
        ...folder,
        entries: folder.entries.pipe(
          Effect.tap(() => Deferred.succeed(counting, undefined)),
          Effect.tap(() => Deferred.await(resume)),
        ),
      });
      yield* store.setKept(a.itemKey, true);
      yield* download(store, a, shared);
      const refused = Effect.fnUntraced(function* (
        operation: Effect.Effect<unknown, StoreFailed>,
      ) {
        const result = yield* Effect.result(operation);
        check(result._tag === "Failure", "record failure hidden");
      });
      const part = yield* store.begin(shared, a);
      const fault = yield* Random.choice([
        {
          read: dataName(shared),
          write: ".part",
          load: store.read(shared, 0, size),
          save: store.write(shared, 0, bytes(shared)),
        },
        {
          read: `${shared.md5}.head`,
          write: `${shared.md5}.head`,
          load: store.find(a.attachmentKey),
          save: store.open(shared, a),
        },
        {
          read: dataName(shared),
          write: ".part",
          load: store.read(shared, 0, size),
          save: store.stage(part, 0, bytes(shared)),
        },
      ]);
      trace.push(fault.write);
      faults.read = fault.read;
      yield* refused(fault.load);
      faults.read = "";
      faults.write = fault.write;
      yield* refused(fault.save);
      faults.write = "";
      yield* store.discard(part);
      yield* readable(store);
      yield* checkCrashes(new Map());
      const network = (pdf: typeof shared) =>
        Effect.succeed({
          kind: "ranged" as const,
          ...pdf,
          read: (at: number, length: number) =>
            Effect.succeed(bytes(pdf).slice(at, at + length)),
        });
      const reader = Effect.fnUntraced(function* (attachment: typeof a) {
        const presence = yield* store.open(other, attachment);
        return yield* storeBackedSource({
          store,
          file: other,
          presence,
          network: network(partial),
        });
      });
      const clear = yield* Random.nextBoolean;
      const eviction = yield* Effect.forkChild(
        store.evict(
          clear ? { kind: "clear" } : { kind: "fit", limit: 0 },
          guard,
        ),
      );
      yield* Deferred.await(counting);
      const first = yield* reader(b);
      const cut = yield* Random.nextIntBetween(1, size - 1);
      yield* Effect.flip(store.write(other, 0, bytes(other).slice(0, cut)));
      const second = yield* reader(c);
      const presence = yield* storedPresence(store, other, d);
      const staged = yield* Random.nextBoolean;
      const keep = Effect.gen(function* () {
        yield* store.setKept(d.itemKey, true);
        kept.set(d, null);
        if (staged) {
          const part = yield* store.begin(other, d);
          yield* store.stage(part, cut, bytes(other).slice(cut));
          yield* store.stage(part, 0, bytes(other).slice(0, cut));
          yield* store.commit(part);
          yield* storedPresence(store, other, d);
        } else {
          yield* fillFile(
            { store, file: other, presence, owner: d, network: network(other) },
            () => Effect.void,
          );
        }
        kept.set(d, other);
      });
      const changed = (tab: typeof first) =>
        Effect.map(Effect.flip(tab.read(cut, size - cut)), (error) =>
          check(error.reason === "changed", "source did not change"),
        );
      const tabs = (yield* Random.nextBoolean)
        ? ([first, second] as const)
        : ([second, first] as const);
      const race = yield* Random.nextBoolean;
      const actions = race
        ? [
            Effect.all([Effect.result(keep), changed(tabs[0])], {
              concurrency: 2,
            }),
            changed(tabs[1]),
          ]
        : [keep, changed(tabs[0]), changed(tabs[1])];
      trace.push(staged ? "staged" : "ranges", race ? "race" : "keep first");
      for (const action of actions) {
        const before = new Map(kept);
        yield* action;
        yield* readable(store);
        yield* checkCrashes(before);
      }
      if (!kept.get(d)) {
        const before = new Map(kept);
        trace.push("retry");
        yield* download(store, d, other);
        kept.set(d, other);
        yield* readable(store);
        yield* checkCrashes(before);
      }
      yield* store.close(other);
      yield* store.close(other);
      yield* Deferred.succeed(resume, undefined);
      yield* Fiber.join(eviction);
      yield* readable(store);
      yield* download(store, b, shared);
      yield* store.open(partial, c);
      yield* Effect.flip(store.write(partial, 0, bytes(partial).slice(0, 2)));
      yield* store.close(partial);
      yield* checkCrashes(new Map(kept));
      for (let step = 0; step < 16; step++) {
        const op =
          step === 0
            ? "read failure"
            : step === 1
              ? "fail"
              : yield* Random.choice(operations);
        trace.push(op);
        const before = new Map(kept);
        switch (op) {
          case "keep": {
            const key = yield* Random.choice([a, d, e] as const);
            const pdf = key === a ? shared : other;
            yield* store.setKept(key.itemKey, true);
            yield* download(store, key, pdf);
            kept.set(key, pdf);
            break;
          }
          case "unkeep": {
            const key = yield* Random.choice([a, d, e] as const);
            yield* store.setKept(key.itemKey, false);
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
              store.setKept(e.itemKey, !kept.has(e)),
            );
            faults.interrupt = false;
            store = yield* makeFileStore(folder);
            check(result._tag === "Failure", "write failure hidden");
            break;
          }
          case "restart":
            store = yield* makeFileStore(folder);
            break;
          case "drop":
            yield* store.drop(partial);
            break;
          case "fit": {
            const limit = yield* Random.nextIntBetween(0, size);
            yield* store.evict({ kind: "fit", limit }, guard);
            break;
          }
          case "pending PDF":
            if (kept.has(a)) {
              yield* store.open(partial, a);
              yield* store.close(partial);
            }
            break;
          case "upgrade PDF":
            yield* download(store, b, other);
            break;
          case "read failure": {
            faults.read = "owners";
            store = yield* makeFileStore(folder);
            const result = yield* Effect.result(store.setKept(e.itemKey, true));
            faults.read = "";
            check(result._tag === "Failure", "read failure hidden");
            yield* store.setKept(e.itemKey, true);
            yield* download(store, e, other);
            kept.set(e, other);
            store = yield* makeFileStore(folder);
            break;
          }
          case "extra owner": {
            yield* put(base, `${a.attachmentKey}.owner`, bytes(partial));
            store = yield* makeFileStore(folder);
            const fit = yield* store.evict({ kind: "fit", limit: 0 }, guard);
            check(fit.usage.notKept === 0, "extra owner blocked eviction");
            break;
          }
        }
        yield* readable(store);
        yield* checkCrashes(before);
      }
      trace.push("restart", "fit 0");
      store = yield* makeFileStore(folder);
      const fit = yield* store.evict({ kind: "fit", limit: 0 }, guard);
      check(fit.usage.notKept === 0, "unclaimed bytes after restart");
      yield* readable(store);
      expect(Object.fromEntries(failures)).toEqual({});
    }).pipe(Random.withSeed(seed)),
);

const goals = [
  { kind: "fit", limit: 0 },
  { kind: "clear" },
  { kind: "item", itemKey: b.itemKey },
] as const;

const worker = Effect.fnUntraced(function* (name: string, folder: StoreFolder) {
  const protocols = yield* makeInMemoryRpcProtocols;
  yield* serveFolder(name, folder).pipe(
    Effect.provideService(RpcServer.Protocol, protocols.server),
    Effect.forkScoped,
  );
  const client = yield* RpcClient.make(AttachmentStoreRpc).pipe(
    Effect.provideService(RpcClient.Protocol, protocols.client),
  );
  return storeOverClient(Effect.succeed(client));
});

it.effect(
  "forgets the old count when a failed publish leads to a cache reset",
  () =>
    Effect.gen(function* () {
      const base = memoryStoreFolder();
      const { folder, faults } = disk(base);
      const store = yield* makeFileStore(folder);
      yield* download(store, a, shared);
      expect((yield* store.usage).notKept).toBe(size);
      faults.failAt = 6;
      yield* Effect.flip(store.setKept(a.itemKey, true));
      faults.failAt = Infinity;
      base.tear("owners", 1);
      const reset = yield* store.usage;
      expect(reset).toEqual({ kept: 0, notKept: 0 });
      expect(base.contents(dataName(shared))).toBeUndefined();
    }),
);

it.effect.each(Array.from({ length: 2016 }, (_, i) => 31000 + i))(
  "recovers a full folder shared by two workers at each mutation (seed %i)",
  (seed) =>
    Effect.gen(function* () {
      const base = memoryStoreFolder();
      const { folder, faults, crashes } = disk(base);
      const scenario = seed - 31000;
      const name = `worker-test-${seed}`;
      const parent = yield* Effect.scope;
      const scope = yield* Scope.fork(parent, "sequential");
      const first = yield* Scope.provide(scope)(worker(name, folder));
      yield* first.usage;
      let starts = 0;
      const second = yield* worker(name, {
        ...folder,
        names: Effect.tap(folder.names, () =>
          Effect.sync(() => {
            starts++;
          }),
        ),
      });
      const goal = goals[seed % goals.length]!;
      const guard = { open: [] };
      const check = Effect.fnUntraced(function* (store: Store) {
        const saved = yield* store.keptItems;
        expect(saved).toContain(a.itemKey);
        const lookup = yield* store.find(a.attachmentKey);
        const found = Option.getOrThrow(lookup);
        yield* store.open(found.file, found.owner);
        const actual = yield* store.read(shared, 0, size);
        expect(actual).toEqual(Option.some(bytes(shared)));
        yield* store.close(shared);
      });
      yield* second.setKept(a.itemKey, true);
      yield* download(second, a, shared);
      const cut = yield* Random.nextIntBetween(0, size - 1);
      yield* first.open(other, b);
      if (cut > 0)
        yield* Effect.flip(first.write(other, 0, bytes(other).slice(0, cut)));
      yield* first.close(other);
      expect((yield* first.usage).notKept).toBe(0);
      faults.failAt = 6;
      yield* Effect.flip(first.setKept(c.itemKey, true));
      faults.failAt = Infinity;
      const staged = Effect.acquireUseRelease(
        second.begin(other, b),
        (part) =>
          Effect.andThen(
            second.stage(part, 0, bytes(other)),
            second.commit(part),
          ),
        (part) => second.discard(part),
      );
      const grow =
        Math.floor(scenario / 72) % 2 === 0
          ? download(second, b, other)
          : staged;
      faults.failAt = 1 + (Math.floor(scenario / 3) % 24);
      const resultOfGrowth = yield* Effect.result(grow);
      faults.failAt = Infinity;
      if (resultOfGrowth._tag === "Failure") yield* grow;
      expect((yield* first.usage).notKept).toBe(size);
      const publishers = [
        download(first, b, other),
        second.setKept(b.itemKey, true),
      ] as const;
      faults.failAt = 1 + (Math.floor(scenario / 3) % 24);
      const writes = yield* Effect.all(publishers, {
        concurrency: 2,
        mode: "result",
      });
      faults.failAt = Infinity;
      yield* check(first);
      for (const [i, result] of writes.entries())
        if (result._tag === "Failure") yield* publishers[i]!;
      yield* check(second);
      const saved = yield* second.keptItems;
      expect(saved).toContain(b.itemKey);
      const downloaded = yield* second.find(b.attachmentKey);
      expect(Option.isSome(downloaded)).toBe(true);
      const both = yield* first.usage;
      expect(both).toEqual({ kept: 2 * size, notKept: 0 });
      yield* second.open(shared, a);
      yield* second.open(other, b);
      yield* first.setKept(b.itemKey, false);
      const split = yield* first.usage;
      expect(split).toEqual({ kept: size, notKept: size });
      const held = yield* first.holdings;
      expect(held).toHaveLength(2);
      expect((yield* first.evict(goal, guard)).freed).toBe(0);
      yield* first.setKept(c.itemKey, true);
      yield* first.setKept(c.itemKey, false);
      const live = yield* second.read(other, 0, size);
      expect(live).toEqual(Option.some(bytes(other)));
      const before = base.contents("owners");
      yield* second.setKept(b.itemKey, true);
      crashes.length = 0;
      faults.quota = base.bytes();
      faults.compete = true;
      faults.failAt = 6;
      yield* first.setKept(b.itemKey, false);
      const names = yield* folder.names;
      expect(names).toContain("backup");
      expect(base.contents("owners")).toEqual(before);
      faults.failAt = Infinity;
      expect(starts).toBe(0);
      const takeover = seed % 2 === 0;
      if (takeover) yield* Scope.close(scope, Exit.void);
      expect((yield* second.evict(goal, guard)).freed).toBe(0);
      expect(starts).toBe(takeover ? 1 : 0);
      yield* second.close(other);
      yield* second.setKept(b.itemKey, true);
      faults.failAt = 1 + (Math.floor(scenario / 6) % 28);
      const unkeep = second.setKept(b.itemKey, false);
      const remove = second.evict(goal, guard);
      const result = yield* Effect.result(Effect.andThen(unkeep, remove));
      if (faults.failAt > 0) expect(result._tag).toBe("Success");
      faults.failAt = Infinity;
      const remaining = base.contents(dataName(other))?.length ?? 0;
      if (remaining > 0) {
        expect(
          (yield* second.holdings).some((h) => h.itemKey === b.itemKey),
        ).toBe(true);
      }
      if (Math.floor(scenario / 168) % 2 === 0) {
        yield* unkeep;
        const retried = yield* remove;
        expect(retried.freed).toBe(remaining);
        expect(base.contents(dataName(other))).toBeUndefined();
      }
      yield* second.close(shared);
      for (const snapshot of [base.snapshotAfterCrash(), ...crashes]) {
        const full = disk(snapshot);
        full.faults.quota = snapshot.bytes();
        full.faults.compete = true;
        const restarted = yield* makeFileStore(full.folder);
        yield* check(restarted);
        yield* restarted.setKept(b.itemKey, false);
        yield* restarted.evict(goal, guard);
        expect(snapshot.contents(dataName(other))).toBeUndefined();
        yield* check(restarted);
      }
    }).pipe(Random.withSeed(seed)),
);

it.effect.each([false, true])(
  "never reuses unverified bytes with all cache mutations refused (restart %s)",
  (restart) =>
    Effect.gen(function* () {
      const base = memoryStoreFolder();
      let refused = false;
      const readOnly = (folder: StoreFolder): StoreFolder => {
        const failure = Effect.fail(storeFailed("read only"));
        return {
          ...folder,
          open: (name, mode) =>
            refused && mode === "create" ? failure : folder.open(name, mode),
          move: (from, to) => (refused ? failure : folder.move(from, to)),
          remove: (name) => (refused ? failure : folder.remove(name)),
        };
      };
      const store = yield* makeFileStore(readOnly(base));
      yield* store.open(shared, a);
      yield* store.close(shared);
      yield* put(base, shared.md5, bytes(other));
      const log = new Uint8Array(16);
      new DataView(log.buffer).setFloat64(8, size, true);
      yield* put(base, `${shared.md5}.ranges`, log);
      refused = true;
      yield* Effect.ignore(store.drop(shared, "corrupt"));
      const next = restart
        ? yield* makeFileStore(readOnly(base.snapshotAfterCrash()))
        : store;
      const read = yield* next.read(shared, 0, 4);
      expect(read).toEqual(Option.none());
      yield* Effect.flip(next.open(shared, a));
      const network = Effect.succeed({
        ...shared,
        kind: "ranged" as const,
        read: (offset: number, length: number) =>
          Effect.succeed(shared.bytes.slice(offset, offset + length)),
      });
      yield* Effect.flip(
        fillFile(
          {
            store: next,
            owner: a,
            file: shared,
            presence: presenceOf([]),
            network,
          },
          () => Effect.void,
        ),
      );
      refused = false;
      const presence = yield* storedPresence(next, shared, a);
      expect(presence).toEqual([]);
      yield* fillFile(
        { store: next, owner: a, file: shared, presence, network },
        () => Effect.void,
      );
      const kept = yield* next.read(shared, 0, size);
      expect(kept).toEqual(Option.some(shared.bytes));
    }),
);

it.effect.each(["write", "commit"])(
  "refuses a complete wrong digest at %s before publication",
  (path) =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      const store = yield* makeFileStore(folder);
      yield* store.open(shared, a);
      if (path === "write")
        yield* Effect.flip(store.write(shared, 0, bytes(other)));
      else {
        const part = yield* store.begin(shared, a);
        yield* store.stage(part, 0, bytes(other));
        yield* Effect.flip(store.commit(part));
      }
      const restarted = yield* makeFileStore(folder.snapshotAfterCrash());
      const read = yield* restarted.read(shared, 0, 1);
      expect(read).toEqual(Option.none());
    }),
);

it.effect.each([false, true])(
  "rechecks a damaged verified file even if Drop never reaches the worker (restart %s)",
  (restart) =>
    Effect.gen(function* () {
      const base = memoryStoreFolder();
      const first = yield* makeFileStore(base);
      yield* download(first, a, shared);
      yield* put(base, dataName(shared), bytes(other));
      const store = restart
        ? yield* makeFileStore(base.snapshotAfterCrash())
        : first;
      const presence = yield* storedPresence(store, shared, a);
      expect(presence).toEqual([]);
      const prefix = yield* store.read(shared, 0, 4);
      expect(prefix).toEqual(Option.none());
      const damaged = yield* store.holdings;
      expect(damaged).toMatchObject([
        { check: { _tag: "Rejected", reason: "digest" } },
      ]);
      yield* download(store, a, shared);
      const repaired = yield* store.holdings;
      expect(repaired).toMatchObject([{ check: { _tag: "Verified" } }]);
    }),
);
