import type {
  CitekeyStore,
  StoredRecord,
} from "#worker/citation-index/store.ts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Stream } from "effect";
import { expect } from "vitest";

import { decodeDocumentChunks } from "./document-reply.ts";
import { makeInProcessClient } from "./in-process.ts";

import { documentStream } from "#worker/citation-index/document-chunks.ts";

function memoryStore(): CitekeyStore {
  const records = new Map<string, StoredRecord>();
  return {
    load: () => Promise.resolve([...records.values()]),
    get: (path) => Promise.resolve(records.get(path)),
    getMany: (paths) =>
      Promise.resolve(paths.flatMap((path) => records.get(path) ?? [])),
    put: (record) => {
      records.set(record.path, record);
      return Promise.resolve();
    },
    drop: (path) => {
      records.delete(path);
      return Promise.resolve();
    },
    clear: () => {
      records.clear();
      return Promise.resolve();
    },
    [Symbol.dispose]() {},
  };
}

const note = (lines: number) =>
  Array.from(
    { length: lines },
    (_, line) =>
      `Paragraph ${line} cites [@key${line}] and @other${line} and [[Note ${line}]] [see @a${line}, p. 3; -@b${line}].`,
  ).join("\n");

it.effect(
  "streams a long note's document in chunks of at most 256 KB that decode to the stored document",
  () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const client = yield* makeInProcessClient(() => Promise.resolve(store));
      const text = note(20_000);
      yield* client.Index({
        appId: "app",
        path: "long.md",
        generation: 1,
        text,
        mtime: 1,
        size: text.length,
      });
      const chunks = yield* Stream.runCollect(
        client.Document({ appId: "app", path: "long.md" }),
      );
      expect(chunks.length).toBeGreaterThan(10);
      const stored = (yield* Effect.promise(() => store.get("long.md")))!;
      const messages = yield* Stream.runCollect(
        Stream.chunks(documentStream({ ...stored, anchors: "" })),
      );
      expect(messages.map((message) => message.length)).toEqual(
        chunks.map(() => 1),
      );
      for (const chunk of chunks)
        expect(chunk.length).toBeLessThanOrEqual(256 * 1024 + 64);
      const decoded = yield* decodeDocumentChunks(Stream.fromIterable(chunks));
      expect(decoded?.citations).toEqual(stored.citations);
      expect(decoded?.citekeys).toEqual(stored.citekeys);
      expect(decoded?.wikilinks).toEqual(stored.wikilinks);
      expect(decoded?.path).toBe("long.md");
      const missing = yield* decodeDocumentChunks(
        client.Document({ appId: "app", path: "missing.md" }),
      );
      expect(missing).toBeNull();
    }).pipe(Effect.scoped),
  60_000,
);

it.effect(
  "returns nothing from a document stream interrupted after its first chunk",
  () =>
    Effect.gen(function* () {
      const header = JSON.stringify({
        path: "a.md",
        mtime: 1,
        size: 1,
        scannerRevision: 1,
        anchors: "x",
      });
      const chunk = JSON.stringify({ field: "citekeys", items: [] });
      const read = yield* Deferred.make<void>();
      let applied = false;
      const fiber = yield* decodeDocumentChunks(
        Stream.concat(
          Stream.make(header, chunk),
          Stream.fromEffect(Deferred.succeed(read, undefined)).pipe(
            Stream.flatMap(() => Stream.never),
          ),
        ),
      ).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            applied = true;
          }),
        ),
        Effect.forkChild,
      );
      yield* Deferred.await(read);
      const exit = yield* Fiber.interrupt(fiber).pipe(
        Effect.andThen(Fiber.await(fiber)),
      );
      expect(Exit.hasInterrupts(exit)).toBe(true);
      expect(applied).toBe(false);
    }),
);

it.effect("fails a document chunk of a wrong shape", () =>
  Effect.gen(function* () {
    const header = JSON.stringify({
      path: "a.md",
      mtime: 1,
      size: 1,
      scannerRevision: 1,
      anchors: "x",
    });
    const error = yield* Effect.flip(
      decodeDocumentChunks(
        Stream.make(header, JSON.stringify({ field: "citekeys", items: 1 })),
      ),
    );
    expect(error._tag).toBe("ParseFailed");
  }),
);
