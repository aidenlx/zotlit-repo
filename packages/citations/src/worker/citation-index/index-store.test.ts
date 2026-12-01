import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import type { IndexRequest } from "./index-store.ts";
import { makeIndexStore } from "./index-store.ts";
import { scanNote } from "./scan-note.ts";
import type { CitekeyStore, StoredRecord } from "./store.ts";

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

const answerAfterOneAddedCitekey = (lines: number) =>
  Effect.gen(function* () {
    const index = yield* makeIndexStore(
      () => Promise.resolve(memoryStore()),
      (request: IndexRequest) => Effect.sync(() => scanNote(request.text)),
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

const indexTwice = (before: string, after: string) =>
  Effect.gen(function* () {
    const index = yield* makeIndexStore(
      () => Promise.resolve(memoryStore()),
      (request: IndexRequest) => Effect.sync(() => scanNote(request.text)),
    );
    const request = { path: "draft.md", size: 1 };
    yield* index.index({ ...request, mtime: 1, generation: 1, text: before });
    const answer = yield* index.index({
      ...request,
      mtime: 2,
      generation: 2,
      text: after,
    });
    return { index, answer };
  });

const CITED = "Intro [@doe2024] and [[Doe 2024]] then [@doe2024].";

it.effect.each([
  { typed: `Typed ${CITED}`, runs: [{ from: 6, delta: 6 }] },
  {
    typed: CITED.replace(" then", " and then"),
    runs: [
      { from: 6, delta: 0 },
      { from: 39, delta: 4 },
    ],
  },
])(
  "answers the shift of the citations for text typed outside them",
  ({ typed, runs }) =>
    Effect.gen(function* () {
      const { answer } = yield* indexTwice(CITED, typed);
      expect(answer.changed).toBe(true);
      expect(answer.citationsChanged).toBe(false);
      expect(answer.shifts?.runs).toEqual(runs);
      expect(answer.shifts?.from).not.toBe(answer.shifts?.to);
    }).pipe(Effect.scoped),
);

it.effect.each([
  {
    change: "a locator",
    before: "[@doe2024, p. 1]",
    after: "[@doe2024, p. 12]",
  },
  {
    change: "a Citation Run",
    before: "[[Doe 2024]] [[Roe 2025]]",
    after: "[[Doe 2024]]; [[Roe 2025]]",
  },
  {
    change: "the order",
    before: "[@doe2024] [@roe2025]",
    after: "[@roe2025] [@doe2024]",
  },
])(
  "answers a changed citation with no shift when $change changed",
  ({ before, after }) =>
    Effect.gen(function* () {
      const { answer } = yield* indexTwice(before, after);
      expect(answer.changed).toBe(true);
      expect(answer.citationsChanged).toBe(true);
      expect(answer.shifts).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.effect(
  "answers one shift run with the same bytes for 200 and 20,000 lines",
  () =>
    Effect.gen(function* () {
      const answerOf = (lines: number) => {
        const text = Array.from(
          { length: lines },
          (_, line) => `Line ${line} cites [@key${line}].`,
        ).join("\n");
        return Effect.map(indexTwice(text, `x${text}`), ({ answer }) => answer);
      };
      const short = yield* answerOf(200);
      const long = yield* answerOf(20_000);
      expect(long.shifts?.runs).toEqual([{ from: 13, delta: 1 }]);
      expect(JSON.stringify(long).length).toBe(JSON.stringify(short).length);
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps the stored citations out of Records and answers them for a document",
  () =>
    Effect.gen(function* () {
      const { index, answer } = yield* indexTwice(CITED, `Typed ${CITED}`);
      const [record] = yield* index.records(["draft.md"]);
      expect(Object.keys(record!)).not.toContain("citations");
      const document = yield* index.document("draft.md");
      expect(document?.citations.map(({ start }) => start)).toEqual([12, 45]);
      expect(document?.anchors).toBe(answer.shifts?.to);
      const missing = yield* index.document("missing.md");
      expect(missing).toBeNull();
    }).pipe(Effect.scoped),
);
