import { Effect, Fiber } from "effect";

import { entryName } from "./layout.ts";
import type { AttachmentStore } from "./store.ts";

import { fileIdentity } from "#__fixtures__/attachment-file.ts";
import { watchFile } from "#core/attachment-file/stored-source.ts";
import { connectAttachmentStore } from "#core/attachment-file/worker-host.ts";

declare const __ATTACHMENT_STORE_WORKER__: string;

const SIZE = 8 * 1024 * 1024;
const RANGE = 64 * 1024;
const MIB = 1024 * 1024;
const ROUND_TRIPS = 10;
const ROOT = "zotlit-attachment-store-test";
const FOLDER = [ROOT, "vault", "files"];
const bytes = seededBytes();
const file = fileIdentity(bytes);
const downloaded = fileIdentity(bytes.subarray(0, 4 * RANGE));
const leftover = fileIdentity(bytes.subarray(0, RANGE));
const owner = {
  attachmentKey: "ABCD2345",
  itemKey: "WXYZ6789",
  name: "Probe.pdf",
};

function seeded(seed: number) {
  let state = seed;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

function seededBytes(): Uint8Array {
  const next = seeded(0x2545f491);
  const bytes = new Uint8Array(SIZE);
  const words = new Uint32Array(bytes.buffer);
  for (let i = 0; i < words.length; i++) words[i] = next();
  return bytes;
}

function shuffledStarts(): number[] {
  const next = seeded(0x9e3779b9);
  const starts = Array.from({ length: SIZE / RANGE }, (_, i) => i * RANGE);
  for (let i = starts.length - 1; i > 0; i--) {
    const j = next() % (i + 1);
    [starts[i], starts[j]] = [starts[j]!, starts[i]!];
  }
  return starts;
}

const withStore = <A, E>(
  source: string,
  run: (store: AttachmentStore["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(
        connectAttachmentStore(Effect.succeed(source), FOLDER),
        (store) => run(store),
      ),
    ),
  );

/** Terminating the Worker releases its access handles a moment later. */
async function removeFolder() {
  const root = await navigator.storage.getDirectory();
  for (let attempt = 1; ; attempt++) {
    try {
      await root.removeEntry(ROOT, { recursive: true });
      return;
    } catch (error) {
      if (
        attempt === 50 ||
        !(error instanceof DOMException) ||
        error.name !== "NoModificationAllowedError"
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

async function directoryOfStore() {
  let directory = await navigator.storage.getDirectory();
  for (const name of FOLDER)
    directory = await directory.getDirectoryHandle(name, { create: true });
  return directory;
}

async function partNames() {
  const directory = await directoryOfStore();
  const names = await Array.fromAsync(directory.keys());
  return names.filter((name) => name.endsWith(".part"));
}

const MANY = 500;
const KEY_LETTERS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const keyOf = (i: number) =>
  Array.from(
    { length: 8 },
    (_, place) =>
      KEY_LETTERS[
        Math.floor(i / KEY_LETTERS.length ** place) % KEY_LETTERS.length
      ],
  ).join("");
const manyBytes = (i: number) => bytes.slice(i, i + 1024);
const manyFile = (i: number) => fileIdentity(manyBytes(i));
const manyOwner = (i: number) => ({
  attachmentKey: keyOf(i),
  itemKey: keyOf(i + MANY),
  name: `${i}.pdf`,
});

const equal = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);

export async function run(): Promise<unknown> {
  const source = __ATTACHMENT_STORE_WORKER__;

  const written = await withStore(source, (store) =>
    Effect.gen(function* () {
      yield* store.open(file, owner);
      const part = yield* store.begin(file, owner);
      let usable = 0;
      for (const start of shuffledStarts()) {
        const range = bytes.slice(start, start + RANGE);
        yield* store.stage(part, start, range);
        if (equal(range, bytes.subarray(start, start + RANGE))) usable++;
      }
      yield* store.commit(part);
      return usable;
    }),
  );
  const reopened = await withStore(source, (store) =>
    Effect.gen(function* () {
      const presence = yield* store.open(file, owner);
      const whole = yield* store.read(file, 0, SIZE);
      const times: number[] = [];
      let answered = 0;
      for (let i = 0; i < ROUND_TRIPS; i++) {
        const start = performance.now();
        const read = yield* store.read(file, (i * MIB) % SIZE, MIB);
        times.push(performance.now() - start);
        if (read._tag === "Some" && read.value.byteLength === MIB) answered++;
      }
      times.sort((a, b) => a - b);
      yield* store.write(leftover, 0, bytes.slice(0, RANGE));
      yield* store.setKept(owner.itemKey, true);
      const evicted = yield* Effect.exit(
        store.evict({ kind: "clear" }, { open: [] }),
      );
      yield* store.setKept(owner.itemKey, false);
      const whileOpen = yield* store.evict({ kind: "clear" }, { open: [] });
      return {
        presence,
        evictedLeftover: evicted._tag,
        openFileFreed: whileOpen.freed,
        equal: whole._tag === "Some" && equal(whole.value, bytes),
        answered,
        medianMs: (times[4]! + times[5]!) / 2,
      };
    }),
  );
  const renamed = { ...owner, name: `Paper\n${"2".repeat(32)}` };
  const nameAfterReplace = await withStore(source, (store) =>
    Effect.gen(function* () {
      yield* store.setKept(owner.itemKey, true);
      yield* store.open(file, renamed);
      yield* store.close(file);
      yield* store.open(file, manyOwner(0));
      yield* store.drop(file);
      const found = yield* store.find(owner.attachmentKey);
      return found._tag === "Some" ? found.value.owner.name : null;
    }),
  );
  const directory = await directoryOfStore();
  await directory.getFileHandle(`${owner.attachmentKey}.owner`, {
    create: true,
  });
  const shared = await withStore(source, (store) =>
    Effect.gen(function* () {
      const eviction = yield* store.evict(
        { kind: "fit", limit: 0 },
        { open: [] },
      );
      const usage = yield* store.usage;
      const read = yield* store.read(file, 0, SIZE);
      yield* store.setKept(owner.itemKey, false);
      return {
        nameAfterReplace,
        freed: eviction.freed,
        kept: usage.kept,
        equal: read._tag === "Some" && equal(read.value, bytes),
      };
    }),
  );
  const handle = await directory.getFileHandle(
    entryName({ kind: "data", md5: file.md5 }),
  );
  const writer = await handle.createWritable();
  await writer.write(bytes.slice().fill(0, 0, RANGE));
  await writer.close();
  const damaged = await withStore(source, (first) =>
    Effect.gen(function* () {
      const closed = Promise.withResolvers<void>();
      const notified: string[] = [];
      const record = (name: string) => {
        notified.push(name);
        if (notified.length === 2) closed.resolve();
      };
      watchFile(first, file)(() => record("first"));
      const presence = yield* Effect.promise(() =>
        withStore(source, (second) =>
          Effect.gen(function* () {
            watchFile(second, file)(() => record("second"));
            watchFile(second, leftover)(() => notified.push("other"));
            const ranges = yield* second.open(file, owner);
            yield* Effect.promise(() => closed.promise).pipe(
              Effect.timeoutOption("3 seconds"),
            );
            return ranges;
          }),
        ),
      );
      return { presence, notified: notified.sort() };
    }),
  );
  const staged = await withStore(source, (store) =>
    Effect.gen(function* () {
      const part = yield* store.begin(downloaded, owner);
      for (let at = 0; at < downloaded.size; at += RANGE)
        yield* store.stage(part, at, bytes.slice(at, at + RANGE));
      const unseen = yield* store.read(downloaded, 0, RANGE);
      yield* store.commit(part);
      const read = yield* store.read(downloaded, 0, downloaded.size);
      const left = yield* store.begin(downloaded, owner);
      yield* store.stage(left, 0, bytes.slice(0, RANGE));
      return {
        unseen: unseen._tag,
        equal:
          read._tag === "Some" &&
          equal(read.value, bytes.subarray(0, downloaded.size)),
      };
    }),
  );
  const leftByCrash = (await partNames()).length;
  await withStore(source, (store) => store.usage);
  const leftAfterStart = (await partNames()).length;
  await removeFolder();
  const removed = await withStore(source, (store) =>
    Effect.gen(function* () {
      const found = yield* store.find(owner.attachmentKey);
      const presence = yield* store.open(file, owner);
      const read = yield* store.read(file, 0, RANGE);
      return { found: found._tag, presence, read: read._tag };
    }),
  );
  await removeFolder();
  const held = await withStore(source, (second) =>
    Effect.gen(function* () {
      const during = yield* Effect.promise(() =>
        withStore(source, (first) =>
          Effect.gen(function* () {
            yield* first.open(leftover, owner);
            yield* first.close(leftover);
            yield* first.usage;
            yield* second.open(leftover, owner);
            yield* second.write(leftover, 0, bytes.slice(0, RANGE));
            const usage = yield* first.usage;
            const eviction = yield* first.evict(
              { kind: "clear" },
              { open: [] },
            );
            const read = yield* first.read(leftover, 0, RANGE);
            return { usage, freed: eviction.freed, read: read._tag };
          }),
        ),
      );
      const closedViews = Promise.withResolvers<void>();
      let views = 0;
      const close = () => {
        if (++views === 2) closedViews.resolve();
      };
      watchFile(second, leftover)(close);
      watchFile(second, leftover)(close);
      yield* second.keptItems;
      yield* Effect.promise(async () => {
        const folder = await directoryOfStore();
        await folder.removeEntry(
          entryName({ kind: "head", md5: leftover.md5 }),
        );
      });
      yield* second.find(owner.attachmentKey);
      yield* second.holdings;
      yield* Effect.promise(() => closedViews.promise).pipe(
        Effect.timeoutOption("3 seconds"),
      );
      const after = yield* second.evict({ kind: "clear" }, { open: [] });
      const read = yield* second.read(leftover, 0, RANGE);
      yield* second.close(leftover);
      const closed = yield* second.evict({ kind: "clear" }, { open: [] });
      return {
        during,
        views,
        freed: after.freed,
        read: read._tag,
        closed: closed.freed,
      };
    }),
  );
  await removeFolder();
  await withStore(source, (store) =>
    Effect.forEach(
      Array.from({ length: MANY }, (_, i) => i),
      (i) =>
        Effect.gen(function* () {
          yield* store.open(manyFile(i), manyOwner(i));
          yield* store.write(manyFile(i), 0, manyBytes(i));
          yield* store.close(manyFile(i));
        }),
      { concurrency: 1, discard: true },
    ),
  );
  const many = await withStore(source, (store) =>
    Effect.gen(function* () {
      yield* store.find(owner.attachmentKey);
      const start = performance.now();
      const usage = yield* store.usage;
      return { usage, ms: performance.now() - start };
    }),
  );
  const readWhileCounting = await withStore(source, (store) =>
    Effect.gen(function* () {
      const counting = yield* Effect.forkChild(store.usage);
      yield* Effect.yieldNow;
      const read = yield* store.read(manyFile(0), 0, 1024);
      const beforeCount = counting.pollUnsafe() === undefined;
      yield* Fiber.join(counting);
      return { read: read._tag, beforeCount };
    }),
  );
  await removeFolder();
  const dead = await withStore('throw new Error("dead")', (store) =>
    Effect.flip(store.find(owner.attachmentKey)),
  );
  return {
    ranges: SIZE / RANGE,
    written,
    presence: reopened.presence,
    equal: reopened.equal,
    answered: reopened.answered,
    evictedLeftover: reopened.evictedLeftover,
    openFileFreed: reopened.openFileFreed,
    shared,
    damaged,
    staged: { ...staged, leftByCrash, leftAfterStart },
    removed,
    held,
    dead: dead._tag,
    readRoundTripMs: reopened.medianMs,
    many: many.usage,
    usageOfManyMs: many.ms,
    readWhileCounting,
  };
}
