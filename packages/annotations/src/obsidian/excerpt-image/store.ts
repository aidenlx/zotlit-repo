import type {
  ExcerptImage,
  ExcerptImageFormat,
} from "#core/excerpt-image/format.ts";
import { Effect } from "effect";
import { PreventSchedulerYield } from "effect/Scheduler";
import type { DBSchema } from "idb";
import { openDB } from "idb";

import type { ExcerptCache, ExcerptEntry, ExcerptIdentity } from "./service.ts";

import { ExcerptCacheWriteError } from "#core/excerpt-image/error.ts";
import {
  detectExcerptImageFormat,
  isExcerptImage,
} from "#core/excerpt-image/format.ts";

const writing = <A>(run: () => PromiseLike<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => ExcerptCacheWriteError.make({ cause }),
  });

export const EXCERPT_CACHE_BUDGET = 256 * 1024 * 1024;
const SCHEMA_VERSION = 2;

export interface ExcerptStore extends ExcerptCache, Disposable {
  latest(identity: string): Promise<ExcerptIdentity | undefined>;
  putLatest(identity: string, reference: ExcerptIdentity): Promise<void>;
  clear(): Promise<void>;
}

interface StoredExcerpt extends Omit<ExcerptEntry, "format"> {
  key: string;
  byteCount: number;
  lastAccess: number;
  format?: ExcerptImageFormat;
}

interface StoredLatest extends ExcerptIdentity {
  identity: string;
}

interface ExcerptSchema extends DBSchema {
  images: {
    key: string;
    value: StoredExcerpt;
    indexes: { access: number };
  };
  latest: {
    key: string;
    value: StoredLatest;
    indexes: { image: string };
  };
  accounting: {
    key: string;
    value: { totalBytes: number; clock: number };
  };
}

function storedImage(
  record: StoredExcerpt | undefined,
): ExcerptImage | undefined {
  if (!record) return undefined;
  const format = record.format ?? detectExcerptImageFormat(record.bytes);
  const image = format && { bytes: record.bytes, format };
  return image && isExcerptImage(image) ? image : undefined;
}

export async function openExcerptStore(
  appId: string,
  budget = EXCERPT_CACHE_BUDGET,
): Promise<ExcerptStore> {
  const db = await openDB<ExcerptSchema>(
    `${appId}-zotlit-excerpt-images`,
    SCHEMA_VERSION,
    {
      upgrade(database) {
        while (database.objectStoreNames.length > 0)
          database.deleteObjectStore(database.objectStoreNames[0]!);
        database
          .createObjectStore("images", { keyPath: "key" })
          .createIndex("access", "lastAccess");
        database
          .createObjectStore("latest", { keyPath: "identity" })
          .createIndex("image", "key");
        database.createObjectStore("accounting");
      },
      blocking() {
        db.close();
      },
    },
  );
  return {
    async get(key, pdf) {
      const tx = db.transaction(["images", "accounting"], "readwrite");
      void tx.done.catch(() => undefined);
      const images = tx.objectStore("images");
      const accounting = tx.objectStore("accounting");
      const record = await images.get(key);
      const image = storedImage(record);
      if (record && image) {
        if (
          !pdf ||
          (pdf.size === record.pdf.size && pdf.mtimeMs === record.pdf.mtimeMs)
        ) {
          const state = (await accounting.get("state"))!;
          record.lastAccess = ++state.clock;
          await images.put(record);
          await accounting.put(state, "state");
        }
        await tx.done;
        return { bytes: image.bytes, format: image.format, pdf: record.pdf };
      }
      await tx.done;
      return undefined;
    },
    put: Effect.fn("ExcerptStore.put")(
      function* (key, entry) {
        const byteCount = entry.bytes.byteLength;
        if (byteCount > budget) return;
        const tx = yield* Effect.try({
          try: () =>
            db.transaction(["images", "latest", "accounting"], "readwrite"),
          catch: (cause) => ExcerptCacheWriteError.make({ cause }),
        });
        void tx.done.catch(() => undefined);
        yield* Effect.gen(function* () {
          const images = tx.objectStore("images");
          const latest = tx.objectStore("latest");
          const accounting = tx.objectStore("accounting");
          const state = (yield* writing(() => accounting.get("state"))) ?? {
            totalBytes: 0,
            clock: 0,
          };
          const previous = yield* writing(() => images.get(key));
          state.totalBytes += byteCount - (previous?.byteCount ?? 0);
          yield* writing(() =>
            images.put({ ...entry, key, byteCount, lastAccess: ++state.clock }),
          );
          let cursor = yield* writing(() =>
            images.index("access").openCursor(),
          );
          while (cursor && state.totalBytes > budget) {
            const oldest = cursor;
            state.totalBytes -= oldest.value.byteCount;
            let pointing = yield* writing(() =>
              latest.index("image").openCursor(oldest.value.key),
            );
            while (pointing) {
              const reference = pointing;
              yield* writing(() => reference.delete());
              pointing = yield* writing(() => reference.continue());
            }
            yield* writing(() => oldest.delete());
            cursor = yield* writing(() => oldest.continue());
          }
          yield* writing(() => accounting.put(state, "state"));
          yield* writing(() => tx.done);
        }).pipe(
          Effect.onError(() =>
            Effect.promise(async () => {
              try {
                tx.abort();
              } catch {
                // An IndexedDB request failure can already have aborted it.
              }
              await tx.done.catch(() => undefined);
            }),
          ),
        );
      },
      Effect.provideService(PreventSchedulerYield, true),
    ),
    async latest(identity) {
      return await db.get("latest", identity);
    },
    async putLatest(identity, reference) {
      const tx = db.transaction("latest", "readwrite");
      void tx.done.catch(() => undefined);
      await tx.objectStore("latest").put({ identity, ...reference });
      await tx.done;
    },
    async clear() {
      const tx = db.transaction(
        ["images", "latest", "accounting"],
        "readwrite",
      );
      void tx.done.catch(() => undefined);
      await Promise.all([
        tx.objectStore("images").clear(),
        tx.objectStore("latest").clear(),
        tx.objectStore("accounting").clear(),
      ]);
      await tx.done;
    },
    [Symbol.dispose]() {
      db.close();
    },
  };
}
