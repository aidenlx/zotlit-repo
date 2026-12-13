import { Effect, Option, Schema } from "effect";

import { connectAttachmentStore } from "@zotlit/plugin-services/core/attachment-file/worker-host.ts";
import { Md5 } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import type { AttachmentStore } from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import { presentBytes } from "@zotlit/plugin-services/worker/attachment-file/store.ts";

import {
  PROBE_OWNER,
  PROBE_RANGE,
  PROBE_SIZE,
  probeBytes,
  shuffledStarts,
} from "./seeded.ts";

declare const __ATTACHMENT_STORE_WORKER__: string;
declare const __PROBE_MD5__: string;

const MIB = 1024 * 1024;
const SMALL = 1024;
const KEY_LETTERS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const ROUND_TRIPS = 20;
const ROUNDS = 3;
/** The probe's own store folder, apart from the store of any vault, so its evict(0) removes only what the probe wrote. */
const FOLDER = ["zotlit-attachment-store-probe", "files"];

interface ProbeScope {
  readonly zotlitAttachmentStoreProbe?: unknown;
  readonly zotlitAttachmentStoreProbeFiles?: unknown;
}

const keyOf = (i: number) =>
  Array.from(
    { length: 8 },
    (_, place) =>
      KEY_LETTERS[
        Math.floor(i / KEY_LETTERS.length ** place) % KEY_LETTERS.length
      ],
  ).join("");

const hex = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");

const firstDifference = (a: Uint8Array, b: Uint8Array) => {
  const length = Math.min(a.byteLength, b.byteLength);
  for (let at = 0; at < length; at++) if (a[at] !== b[at]) return at;
  return a.byteLength === b.byteLength ? null : length;
};

type Store = AttachmentStore["Service"];
type Identity = Parameters<Store["open"]>[0];

const write = (store: Store, file: Identity, bytes: Uint8Array) =>
  Effect.gen(function* () {
    yield* store.open(file, PROBE_OWNER);
    let written = 0;
    for (const start of shuffledStarts()) {
      yield* store.write(
        file,
        start,
        bytes.subarray(start, start + PROBE_RANGE),
      );
      written++;
    }
    const presence = yield* store.open(file, PROBE_OWNER);
    return { written, presentBytes: presentBytes(presence) };
  });

const read = (store: Store, file: Identity) =>
  Effect.gen(function* () {
    const presence = yield* store.open(file, PROBE_OWNER);
    const whole = yield* store.read(file, 0, PROBE_SIZE);
    const times: number[] = [];
    for (let i = 0; i < ROUND_TRIPS; i++) {
      const start = performance.now();
      yield* store.read(file, (i * MIB) % PROBE_SIZE, MIB);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    yield* store.close(file);
    yield* store.evict({ kind: "clear" }, { keptItems: [], open: [] });
    const usage = yield* store.usage([]);
    return { presence, whole, times, usage };
  });

const smallFile = (i: number) =>
  Effect.map(
    Schema.decodeEffect(Md5)(`e${i.toString(16).padStart(31, "0")}`),
    (md5) => ({
      file: { md5, size: SMALL },
      owner: {
        attachmentKey: keyOf(i),
        itemKey: keyOf(i + 1e6),
        name: `${i}.pdf`,
      },
    }),
  );

const seed = (store: Store, count: number, bytes: Uint8Array) =>
  Effect.forEach(
    Array.from({ length: count }, (_, i) => i),
    (i) =>
      Effect.gen(function* () {
        const { file, owner } = yield* smallFile(i);
        yield* store.open(file, owner);
        yield* store.write(file, 0, bytes.subarray(0, SMALL));
        yield* store.close(file);
      }),
    { concurrency: 1, discard: true },
  ).pipe(Effect.andThen(store.usage([])));

const LIMIT_THAT_KEEPS_ALL = Number.MAX_SAFE_INTEGER;

const timed = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const start = performance.now();
    const value = yield* effect;
    return { value, ms: Math.round(performance.now() - start) };
  });

/** What the opener asks the store before the first page of a stored file, then the eviction that follows an open. */
const firstOpen = (store: Store) =>
  Effect.gen(function* () {
    const { file, owner } = yield* smallFile(0);
    const opened = yield* timed(
      Effect.gen(function* () {
        yield* store.find(owner.attachmentKey);
        yield* store.open(file, owner);
        return yield* store.read(file, 0, SMALL);
      }),
    );
    const evicted = yield* timed(
      store.evict(
        { kind: "fit", limit: LIMIT_THAT_KEEPS_ALL },
        { keptItems: [], open: [] },
      ),
    );
    yield* store.close(file);
    return {
      openMs: opened.ms,
      read: Option.isSome(opened.value) ? "read" : "missing",
      evictMs: evicted.ms,
      evictedFiles: evicted.value.files,
    };
  });

const recount = (store: Store, count: number, bytes: Uint8Array) =>
  Effect.gen(function* () {
    const eviction = yield* store.evict(
      { kind: "fit", limit: 100 * SMALL },
      { keptItems: [], open: [] },
    );
    const { file, owner } = yield* smallFile(count);
    yield* store.open(file, owner);
    yield* store.write(file, 0, bytes.subarray(0, SMALL));
    const read = yield* store.read(file, 0, SMALL);
    yield* store.close(file);
    return { eviction, read: Option.isSome(read) ? "read" : "missing" };
  });

/** Removes the store's index, so the next start counts every file. */
async function removeIndex() {
  let directory = await navigator.storage.getDirectory();
  for (const name of FOLDER)
    directory = await directory.getDirectoryHandle(name);
  await directory.removeEntry("index").catch(() => undefined);
}

export async function run(): Promise<unknown> {
  const scope = globalThis as ProbeScope;
  const phase = scope.zotlitAttachmentStoreProbe;
  if (phase !== "write" && phase !== "read" && phase !== "many")
    throw new Error(
      'Set globalThis.zotlitAttachmentStoreProbe to "write", "read" or "many" first',
    );
  const inStore = <A, E>(run: (store: Store) => Effect.Effect<A, E>) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(
          connectAttachmentStore(
            Effect.succeed(__ATTACHMENT_STORE_WORKER__),
            FOLDER,
          ),
          (store) => run(store),
        ),
      ),
    );
  const file = {
    md5: await Effect.runPromise(Schema.decodeEffect(Md5)(__PROBE_MD5__)),
    size: PROBE_SIZE,
  };
  const bytes = probeBytes();
  if (phase === "many") {
    const count = Number(scope.zotlitAttachmentStoreProbeFiles);
    const failed = (error: unknown) => ({ failed: String(error) });
    const seeded = await inStore((store) => seed(store, count, bytes)).then(
      () => count,
      failed,
    );
    const rounds = [];
    for (let round = 0; round < ROUNDS; round++)
      rounds.push({
        counted: await inStore((store) => timed(store.usage([]))).catch(failed),
        opened: await inStore(firstOpen).catch(failed),
      });
    await removeIndex();
    const fullCount = await inStore((store) => timed(store.usage([]))).catch(
      failed,
    );
    const counted = await inStore((store) =>
      recount(store, count, bytes),
    ).catch(failed);
    const cleared = await inStore((store) =>
      store.evict({ kind: "clear" }, { keptItems: [], open: [] }),
    ).catch(failed);
    return {
      phase,
      folder: FOLDER.join("/"),
      seeded,
      rounds,
      fullCount,
      counted,
      cleared,
    };
  }
  const identity = { folder: FOLDER.join("/"), md5: file.md5, size: file.size };
  if (phase === "write") {
    const counts = await inStore((store) => write(store, file, bytes));
    return {
      phase,
      ...identity,
      ranges: PROBE_SIZE / PROBE_RANGE,
      ...counts,
    };
  }
  const answer = await inStore((store) => read(store, file));
  const actual = Option.getOrNull(answer.whole);
  const difference = actual === null ? null : firstDifference(actual, bytes);
  const equal = actual !== null && difference === null;
  return {
    phase,
    ...identity,
    presentBytes: presentBytes(answer.presence),
    read: actual === null ? "missing" : equal ? "equal" : "different",
    ...(actual !== null && !equal
      ? {
          firstDifference: difference,
          sha256: { expected: await hex(bytes), actual: await hex(actual) },
        }
      : {}),
    readRoundTripMs: {
      median:
        answer.times
          .slice(ROUND_TRIPS / 2 - 1, ROUND_TRIPS / 2 + 1)
          .reduce((a, b) => a + b) / 2,
      max: answer.times.at(-1),
      samples: answer.times.length,
    },
    usageAfterRemoval: answer.usage,
  };
}
