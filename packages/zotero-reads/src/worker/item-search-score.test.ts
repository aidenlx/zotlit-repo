import type { MatchRulePaper } from "#__fixtures__/match-rules.ts";
import type { ZoteroReadsClient } from "#contract/rpc.ts";
import { layer } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { describe, expect } from "vitest";

import { makeInProcessClient } from "./in-process.ts";
import { layerFullTextItemSearch } from "./item-search.ts";
import { layerAbsentFileSystem } from "./serve-web-api.ts";

import { matchRuleSeed } from "#__fixtures__/match-rules.ts";
import sample from "#__fixtures__/openalex-sample.json" with { type: "json" };
import { mobileWebApiSource, seededApi } from "#__fixtures__/web-api.ts";
import { snapshotRevision } from "#desktop/snapshot-revision.ts";

const RECORDED: Readonly<Record<string, number>> = {
  surname: 0.96,
  "surname and year": 1,
  "first two title words": 0.98,
  "surname and a title word": 1,
  "rarest title word": 1,
  "typing, 1 letters": 0.968,
  "typing, 2 letters": 0.989,
  "typing, 3 letters": 1,
  "typing, 4 letters": 1,
  slip: 0.995,
  "CJK title part, 1 characters": 0.7,
  "CJK title part, 2 characters": 0.98,
  "CJK title part, 3 characters": 1,
  "CJK title part, 4 characters": 1,
  "CJK author name": 1,
};

const FIRST_PAGE = 10;
const SEED = matchRuleSeed(
  sample.records.map((record): MatchRulePaper => ({
    key: record.key,
    itemType: "journalArticle",
    title: record.title,
    creators: record.creators.map(
      ([firstName, lastName]) => [firstName!, lastName!] as const,
    ),
    year: record.year,
    venue: record.venue || null,
    court: null,
    citationKey: record.citationKey,
    language: record.language,
    modified: record.modified,
  })),
);
class ScoreReads extends Context.Service<ScoreReads, ZoteroReadsClient>()(
  "zotlit/zotero-reads/ScoreReads",
) {}

const indexBuilt = (reads: ZoteroReadsClient) =>
  Effect.gen(function* () {
    for (;;) {
      const subscribed = yield* Deferred.make<void>();
      const ready = yield* reads.Changes().pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.filter(
          (event) =>
            event._tag === "search-index" && event.state._tag !== "Building",
        ),
        Stream.runHead,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.await(subscribed);
      const answer = yield* Effect.result(
        reads.SearchItems({ libraryIDs: [1], query: "", limit: 1 }),
      );
      if (
        answer._tag === "Success" ||
        answer.failure._tag !== "SearchIndexBuilding"
      )
        return yield* Fiber.interrupt(ready);
      yield* Fiber.join(ready);
    }
  });

const successInFirstPage = Effect.gen(function* () {
  const reads = yield* ScoreReads;
  const found = new Map<string, { hits: number; queries: number }>();
  for (const { query, class: kind, target } of sample.queries) {
    const hits = yield* reads.SearchItems({
      libraryIDs: [1],
      query,
      limit: FIRST_PAGE,
    });
    const tally = found.get(kind) ?? { hits: 0, queries: 0 };
    found.set(kind, {
      hits: tally.hits + (hits.some((hit) => hit.item.key === target) ? 1 : 0),
      queries: tally.queries + 1,
    });
  }
  return Object.fromEntries(
    [...found].map(([kind, { hits, queries }]) => [
      kind,
      Math.round((hits / queries) * 1000) / 1000,
    ]),
  );
});

describe("the real-data score on the online library on the SQLite Engine", () => {
  layer(
    Layer.effect(ScoreReads)(
      Effect.tap(
        makeInProcessClient({
          snapshotRevision,
          itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
        }),
        indexBuilt,
      ),
    ).pipe(
      Layer.provide(
        Layer.merge(
          mobileWebApiSource(
            seededApi(SEED, { userID: 42, username: "reader" }),
          ),
          layerAbsentFileSystem,
        ),
      ),
    ),
  )((it) => {
    it.effect(
      "finds the target in the first ten at or above the recorded share for each query class",
      () =>
        Effect.map(successInFirstPage, (scores) => {
          expect(Object.keys(scores).sort()).toEqual(
            Object.keys(RECORDED).sort(),
          );
          expect(
            Object.entries(scores).filter(
              ([kind, score]) => score < RECORDED[kind]!,
            ),
          ).toEqual([]);
        }),
      120_000,
    );
  });
});
