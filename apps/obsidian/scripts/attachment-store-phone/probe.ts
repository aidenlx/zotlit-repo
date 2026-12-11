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
const ROUND_TRIPS = 20;
/** The probe's own store folder, apart from the store of any vault, so its evict(0) removes only what the probe wrote. */
const FOLDER = ["zotlit-attachment-store-probe", "files"];

interface ProbeScope {
  readonly zotlitAttachmentStoreProbe?: unknown;
}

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

export async function run(): Promise<unknown> {
  const scope = globalThis as ProbeScope;
  const phase = scope.zotlitAttachmentStoreProbe;
  if (phase !== "write" && phase !== "read")
    throw new Error(
      'Set globalThis.zotlitAttachmentStoreProbe to "write" or "read" first',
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
