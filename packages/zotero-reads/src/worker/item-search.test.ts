import type { MatchRuleExpectation } from "#__fixtures__/match-rules.ts";
import type { ZoteroReadsClient } from "#contract/rpc.ts";
import { layer } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { describe, expect } from "vitest";

import { makeInProcessClient } from "./in-process.ts";
import { layerFullTextItemSearch } from "./item-search.ts";
import { layerAbsentFileSystem } from "./serve-web-api.ts";

import {
  MATCH_RULE_PAPERS,
  MATCH_RULE_QUERIES,
  matchRuleName,
  matchRuleSeed,
} from "#__fixtures__/match-rules.ts";
import { mobileWebApiSource, seededApi } from "#__fixtures__/web-api.ts";
import { snapshotRevision } from "#desktop/snapshot-revision.ts";

const SEED = matchRuleSeed(MATCH_RULE_PAPERS);
const VISIBLE_ROWS = 10;
const LIMIT = 50;

const SOURCE = () =>
  Layer.merge(
    mobileWebApiSource(seededApi(SEED, { userID: 42, username: "reader" })),
    layerAbsentFileSystem,
  );

class MatchRuleReads extends Context.Service<
  MatchRuleReads,
  ZoteroReadsClient
>()("zotlit/zotero-reads/MatchRuleReads") {}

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

const keysFor = (query: string) =>
  Effect.gen(function* () {
    const reads = yield* MatchRuleReads;
    const hits = yield* reads.SearchItems({
      libraryIDs: [1],
      query,
      limit: LIMIT,
    });
    return hits.map((hit) => hit.item.key);
  });

function expectRule(keys: readonly string[], rule: MatchRuleExpectation) {
  if (rule.first) expect(keys.slice(0, rule.first.length)).toEqual(rule.first);
  if (rule.top)
    expect(keys.slice(0, VISIBLE_ROWS)).toEqual(
      expect.arrayContaining([...rule.top]),
    );
  if (rule.before) {
    const [above, below] = rule.before;
    expect(keys).toEqual(expect.arrayContaining([above, below]));
    expect(keys.indexOf(above)).toBeLessThan(keys.indexOf(below));
  }
  for (const key of rule.absent ?? []) expect(keys).not.toContain(key);
  if (rule.empty) expect(keys).toEqual([]);
}

describe("the match rules and the highlights of the full-text index on the SQLite Engine", () => {
  layer(
    Layer.effect(MatchRuleReads)(
      Effect.tap(
        makeInProcessClient({
          snapshotRevision,
          itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
        }),
        indexBuilt,
      ),
    ).pipe(Layer.provide(SOURCE())),
  )((it) => {
    for (const rule of MATCH_RULE_QUERIES) {
      it.effect(matchRuleName(rule), () =>
        Effect.map(keysFor(rule.query), (keys) =>
          expectRule(keys, rule.expect),
        ),
      );
    }

    it.effect.each([
      [
        "prospect theo",
        "GAZZZZZ2",
        [
          [0, 8],
          [9, 15],
        ],
      ],
      ["京大", "GAZZZZ29", [[1, 3]]],
      ["言語処", "GAZZZZ28", [[6, 9]]],
      ["kahnemann", "GAZZZZZY", []],
    ] as const)("marks %s in the title of %s", ([query, key, ranges]) =>
      Effect.gen(function* () {
        const reads = yield* MatchRuleReads;
        const hits = yield* reads.SearchItems({
          libraryIDs: [1],
          query,
          limit: LIMIT,
        });
        expect(hits.find((hit) => hit.item.key === key)?.matches).toEqual(
          ranges,
        );
      }),
    );

    it.effect.each([
      [
        "info",
        "GAZZZZY3",
        {
          field: "venue",
          text: "Advances in Neural Information Processing Systems",
          ranges: [[19, 30]],
        },
      ],
      [
        "vaswani",
        "GAZZZZY3",
        {
          field: "creators",
          text: "Ashish Vaswani; Noam Shazeer; Niki Parmar",
          ranges: [[7, 14]],
        },
      ],
      [
        "vaswani2017",
        "GAZZZZY3",
        {
          field: "citationKey",
          text: "vaswani2017attention",
          ranges: [[0, 11]],
        },
      ],
    ] as const)(
      "marks %s outside the title of %s in the field it matched",
      ([query, key, match]) =>
        Effect.gen(function* () {
          const reads = yield* MatchRuleReads;
          const hits = yield* reads.SearchItems({
            libraryIDs: [1],
            query,
            limit: LIMIT,
          });
          const hit = hits.find((found) => found.item.key === key);
          expect(hit?.matches).toEqual([]);
          expect(hit?.fieldMatches).toContainEqual(match);
        }),
    );
  });
});
