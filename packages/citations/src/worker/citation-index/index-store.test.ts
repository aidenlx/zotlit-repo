import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import type { IndexRequest } from "./index-store.ts";
import { makeIndexStore } from "./index-store.ts";
import { scanNote } from "./scan-note.ts";
import type { CitekeyRecord, CitekeyStore } from "./store.ts";

function memoryStore(): CitekeyStore {
  const records = new Map<string, CitekeyRecord>();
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

const answerAfterOneAddedCitekey = (lines: number) =>
  Effect.gen(function* () {
    const index = yield* makeIndexStore(
      () => Promise.resolve(memoryStore()),
      (request: IndexRequest) =>
        Effect.sync(() => scanNote(request.text, { indexOnly: true })),
    );
    const text = Array.from(
      { length: lines },
      (_, line) => `Line ${line} cites @key${line}.`,
    ).join("\n");
    const request = { path: "draft.md", mtime: 1, size: 1 };
    yield* index.index({ ...request, generation: 1, text });
    return yield* index.index({
      ...request,
      generation: 2,
      text: `${text}\nOne more cites @added.`,
    });
  }).pipe(Effect.scoped);

it.effect(
  "answers one added citekey with the same bytes for 200 and 20,000 lines",
  () =>
    Effect.gen(function* () {
      const short = yield* answerAfterOneAddedCitekey(200);
      const long = yield* answerAfterOneAddedCitekey(20_000);
      expect(short.citekeys).toEqual({ added: ["added"], removed: [] });
      expect(long.citekeys).toEqual({ added: ["added"], removed: [] });
      expect(JSON.stringify(long).length).toBe(JSON.stringify(short).length);
    }),
);
