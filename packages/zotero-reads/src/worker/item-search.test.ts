import type { MatchRuleExpectation } from "#__fixtures__/match-rules.ts";
import type { ZoteroReadsClient } from "#contract/rpc.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { layer } from "@effect/vitest";
import type { FileSystem } from "effect";
import { Context, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { cloneByCopy } from "@zotlit/obsidian-desktop/__fixtures__/clone-file.ts";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import type { Connection } from "./connection.ts";
import { makeInProcessClient } from "./in-process.ts";
import type { ItemSearch } from "./item-search.ts";
import { layerFullTextItemSearch } from "./item-search.ts";
import { layerAbsentFileSystem } from "./serve-web-api.ts";
import { WEB_SEARCH } from "./serve-web.ts";

import { findIn, findJobs, findRequest } from "#__fixtures__/find-jobs.ts";
import { fileConfig } from "#__fixtures__/in-process.ts";
import {
  MATCH_RULE_PAPERS,
  MATCH_RULE_QUERIES,
  matchRuleName,
  matchRuleSeed,
} from "#__fixtures__/match-rules.ts";
import { mobileWebApiSource, seededApi } from "#__fixtures__/web-api.ts";
import { layerLocalItemSearch } from "#desktop/local-search.ts";
import { snapshotRevision } from "#desktop/snapshot-revision.ts";
import { layerSource } from "#desktop/source.ts";

const SEED = matchRuleSeed(MATCH_RULE_PAPERS);
/** The citation search corrects a slip in a name. The search of a query reads the words as the researcher typed them. */
const CORRECTS_NO_SLIP: MatchRuleExpectation = { empty: true };
/** The citation search puts the newest paper with a word start, or a citation key that starts with the word, before a paper with the whole word. */
const CITATION_SEARCH_MISSES: ReadonlySet<string> = new Set([
  "xu",
  "xu m",
  "lin",
]);
const VISIBLE_ROWS = 10;
const LIMIT = 50;

const LIBRARY = hostLibrary();
const replicas = mkdtempSync(join(tmpdir(), "zotlit-match-rules-"));
afterAll(() => rmSync(replicas, { recursive: true, force: true }));

const desktopFile = () => {
  const databasePath = join(
    mkdtempSync(join(replicas, "zotero-")),
    "zotero.sqlite",
  );
  {
    using db = new DatabaseSync(databasePath);
    createFixtureSchema(db);
    db.exec(SEED);
  }
  return {
    ...fileConfig(databasePath, null),
    searchIndex:
      LIBRARY === null
        ? null
        : {
            library: LIBRARY,
            version: 1,
            path: join(databasePath, "..", "search.sqlite"),
          },
  };
};

const ENGINES: readonly {
  readonly name: string;
  readonly skip: boolean;
  readonly make: () => {
    readonly source: Layer.Layer<Connection | FileSystem.FileSystem>;
    readonly itemSearch: Layer.Layer<ItemSearch, never, Connection>;
  };
}[] = [
  {
    name: "the full-text index on the SQLite Engine",
    skip: false,
    make: () => ({
      source: Layer.merge(
        mobileWebApiSource(seededApi(SEED, { userID: 42, username: "reader" })),
        layerAbsentFileSystem,
      ),
      itemSearch: layerFullTextItemSearch(WEB_SEARCH),
    }),
  },
  {
    name: `the local index of the file on desktop${LIBRARY === null ? " (skipped: no Search Tokenizer library for this host)" : ""}`,
    skip: LIBRARY === null,
    make: () => {
      const file = desktopFile();
      return {
        source: layerSource({ clone: cloneByCopy, initial: file }).pipe(
          Layer.provideMerge(NodeFileSystem.layer),
        ),
        itemSearch: layerLocalItemSearch(file),
      };
    },
  },
];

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

const papersFor = (search: string) =>
  Effect.gen(function* () {
    const reads = yield* MatchRuleReads;
    const { hits } = yield* findIn(
      reads,
      findRequest(search, { kinds: ["item"] }),
    );
    return hits.map(({ key }) => key);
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

for (const engine of ENGINES)
  describe.skipIf(engine.skip)(
    `the match rules and the highlights of ${engine.name}`,
    () => {
      const { source, itemSearch } = engine.make();
      layer(
        Layer.effect(MatchRuleReads)(
          Effect.tap(
            makeInProcessClient({
              snapshotRevision,
              itemSearch,
              queryJobs: findJobs,
            }),
            indexBuilt,
          ),
        ).pipe(Layer.provide(source)),
      )((it) => {
        for (const rule of MATCH_RULE_QUERIES) {
          const citationSearch = CITATION_SEARCH_MISSES.has(rule.query)
            ? it.effect.fails
            : it.effect;
          citationSearch(matchRuleName(rule), () =>
            Effect.map(keysFor(rule.query), (keys) =>
              expectRule(keys, rule.expect),
            ),
          );
          it.effect(`the search of a query: ${matchRuleName(rule)}`, () =>
            Effect.map(papersFor(rule.query), (keys) =>
              expectRule(
                keys,
                rule.row === "M14" ? CORRECTS_NO_SLIP : rule.expect,
              ),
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
          ["etwork", "GAZZZZY6", [[1, 7]]],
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
    },
  );
