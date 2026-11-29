import type { MatchRuleExpectation } from "#__fixtures__/match-rules.ts";
import type { ZoteroReadsClient } from "#contract/rpc.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it, layer } from "@effect/vitest";
import type { FileSystem } from "effect";
import { Context, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import type { Connection } from "./connection.ts";
import { makeInProcessClient } from "./in-process.ts";
import type { ItemSearch } from "./item-search.ts";
import { layerFullTextItemSearch } from "./item-search.ts";
import { layerAbsentFileSystem } from "./serve-web-api.ts";

import { fileConfig } from "#__fixtures__/in-process.ts";
import {
  MATCH_RULE_PAPERS,
  MATCH_RULE_QUERIES,
  matchRuleName,
  matchRuleSeed,
} from "#__fixtures__/match-rules.ts";
import {
  mobileWebApiSource,
  nodeWebApiSource,
  seededApi,
} from "#__fixtures__/web-api.ts";
import { layerLocalItemSearch } from "#desktop/local-search.ts";
import { snapshotRevision } from "#desktop/snapshot-revision.ts";
import { layerSource } from "#desktop/source.ts";

const SEED = matchRuleSeed(MATCH_RULE_PAPERS);
const VISIBLE_ROWS = 10;
const LIMIT = 50;
const LIBRARY = hostLibrary();
const replicas = mkdtempSync(join(tmpdir(), "zotlit-match-rules-"));
afterAll(() => rmSync(replicas, { recursive: true, force: true }));

type SourceName =
  | "file on desktop"
  | "web-api on desktop"
  | "web-api on the SQLite Engine";

function seededDatabase(): string {
  const path = join(mkdtempSync(join(replicas, "zotero-")), "zotero.sqlite");
  using db = new DatabaseSync(path);
  createFixtureSchema(db);
  db.exec(SEED);
  return path;
}

const desktopFile = () => {
  const databasePath = seededDatabase();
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
const DESKTOP_FILE = desktopFile();

const SOURCES: Record<
  SourceName,
  () => Layer.Layer<Connection | FileSystem.FileSystem>
> = {
  "file on desktop": () =>
    layerSource({ initial: DESKTOP_FILE }).pipe(
      Layer.provideMerge(NodeFileSystem.layer),
    ),
  "web-api on desktop": () =>
    Layer.merge(
      nodeWebApiSource(seededApi(SEED, { userID: 42, username: "reader" }), {
        directory: mkdtempSync(join(replicas, "replica-")),
        searchTokenizer:
          LIBRARY === null ? null : { library: LIBRARY, version: 1 },
      }),
      layerAbsentFileSystem,
    ),
  "web-api on the SQLite Engine": () =>
    Layer.merge(
      mobileWebApiSource(seededApi(SEED, { userID: 42, username: "reader" })),
      layerAbsentFileSystem,
    ),
};

interface Engine {
  readonly name: string;
  readonly sources: Partial<
    Record<SourceName, Layer.Layer<ItemSearch, never, Connection>>
  >;
  readonly gaps: ReadonlySet<string>;
  readonly skip: string | null;
}

const ENGINES: readonly Engine[] = [
  {
    name: "the full-text index",
    sources: {
      "web-api on desktop": layerFullTextItemSearch({
        slipTerms: 8,
        tokenizerVersion: 1,
      }),
      "file on desktop": layerLocalItemSearch(DESKTOP_FILE),
    },
    gaps: new Set(),
    skip:
      LIBRARY === null
        ? `packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch}`
        : null,
  },
  {
    name: "the full-text index on the SQLite Engine",
    sources: {
      "web-api on the SQLite Engine": layerFullTextItemSearch({
        slipTerms: 8,
        tokenizerVersion: 1,
      }),
    },
    gaps: new Set(),
    skip: null,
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
          (event) => event._tag === "search-index" && event.building === null,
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

const names = MATCH_RULE_QUERIES.map(matchRuleName);

describe("the match rule queries", () => {
  it("name each rule once", () => {
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(ENGINES)("name every expected gap of $name", ({ gaps }) => {
    expect(names).toEqual(expect.arrayContaining([...gaps]));
  });
});

for (const engine of ENGINES) {
  for (const [source, itemSearch] of Object.entries(engine.sources)) {
    const title = `the match rules on ${engine.name} over the ${source} source${engine.skip === null ? "" : ` (skipped: ${engine.skip})`}`;
    describe.skipIf(engine.skip !== null)(title, () => {
      layer(
        Layer.effect(MatchRuleReads)(
          Effect.tap(
            makeInProcessClient({ snapshotRevision, itemSearch }),
            indexBuilt,
          ),
        ).pipe(Layer.provide(SOURCES[source as SourceName]())),
      )((it) => {
        for (const rule of MATCH_RULE_QUERIES) {
          const name = matchRuleName(rule);
          const test = engine.gaps.has(name) ? it.effect.fails : it.effect;
          test(name, () =>
            Effect.map(keysFor(rule.query), (keys) =>
              expectRule(keys, rule.expect),
            ),
          );
        }
      });
    });
  }
}

const HIGHLIGHT_SOURCES = [
  ["web-api on desktop", LIBRARY === null],
  ["web-api on the SQLite Engine", false],
] as const;

for (const [source, skipped] of HIGHLIGHT_SOURCES)
  describe.skipIf(skipped)(
    `the title highlights of the full-text index over the ${source} source${skipped ? " (skipped: no Search Tokenizer library for this host)" : ""}`,
    () => {
      layer(
        Layer.effect(MatchRuleReads)(
          makeInProcessClient({
            snapshotRevision,
            itemSearch: layerFullTextItemSearch({
              slipTerms: 8,
              tokenizerVersion: 1,
            }),
          }),
        ).pipe(Layer.provide(SOURCES[source]())),
      )((it) => {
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
      });
    },
  );
