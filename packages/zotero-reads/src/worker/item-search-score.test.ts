import type { MatchRulePaper } from "#__fixtures__/match-rules.ts";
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
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import type { Connection } from "./connection.ts";
import { makeInProcessClient } from "./in-process.ts";
import type { ItemSearch } from "./item-search.ts";
import { layerFullTextItemSearch } from "./item-search.ts";
import { layerAbsentFileSystem } from "./serve-web-api.ts";

import { fileConfig } from "#__fixtures__/in-process.ts";
import { matchRuleSeed } from "#__fixtures__/match-rules.ts";
import sample from "#__fixtures__/openalex-sample.json" with { type: "json" };
import { mobileWebApiSource, seededApi } from "#__fixtures__/web-api.ts";
import { layerLocalItemSearch } from "#desktop/local-search.ts";
import { snapshotRevision } from "#desktop/snapshot-revision.ts";
import { layerSource } from "#desktop/source.ts";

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
const LIBRARY = hostLibrary();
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
const directory = mkdtempSync(join(tmpdir(), "zotlit-score-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function localFile() {
  const databasePath = join(
    mkdtempSync(join(directory, "zotero-")),
    "zotero.sqlite",
  );
  using db = new DatabaseSync(databasePath);
  createFixtureSchema(db);
  db.exec(SEED);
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
}

interface ScoredSource {
  readonly name: string;
  readonly skip: string | null;
  readonly layers: () => {
    readonly itemSearch: Layer.Layer<ItemSearch, never, Connection>;
    readonly connection: Layer.Layer<Connection | FileSystem.FileSystem>;
  };
}

const SOURCES: readonly ScoredSource[] = [
  {
    name: "the local Zotero database on desktop",
    skip:
      LIBRARY === null
        ? `packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch}`
        : null,
    layers: () => {
      const config = localFile();
      return {
        itemSearch: layerLocalItemSearch(config),
        connection: layerSource({ initial: config }).pipe(
          Layer.provideMerge(NodeFileSystem.layer),
        ),
      };
    },
  },
  {
    name: "the online library on the SQLite Engine",
    skip: null,
    layers: () => ({
      itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
      connection: Layer.merge(
        mobileWebApiSource(seededApi(SEED, { userID: 42, username: "reader" })),
        layerAbsentFileSystem,
      ),
    }),
  },
];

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

for (const source of SOURCES)
  describe.skipIf(source.skip !== null)(
    `the real-data score on ${source.name}${source.skip === null ? "" : ` (skipped: ${source.skip})`}`,
    () => {
      const { itemSearch, connection } = source.layers();
      layer(
        Layer.effect(ScoreReads)(
          Effect.tap(
            makeInProcessClient({ snapshotRevision, itemSearch }),
            indexBuilt,
          ),
        ).pipe(Layer.provide(connection)),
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
    },
  );
