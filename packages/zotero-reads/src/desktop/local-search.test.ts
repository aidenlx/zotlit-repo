import type { MatchRulePaper } from "#__fixtures__/match-rules.ts";
import type { FileReadsConfig, ZoteroReadsClient } from "#contract/rpc.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import {
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Ref,
  Stream,
  SubscriptionRef,
} from "effect";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { afterAll } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { LocalSearchFollow } from "@zotlit/db/search";
import {
  followLocalSearchIndex,
  prepareLocalSearchRecords,
  storeLocalSearchMark,
  writeLocalSearchChanges,
  writeLocalSearchRecords,
} from "@zotlit/db/search";
import { writePendingDocuments } from "@zotlit/item-lookup";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import type { LocalItemSearchOptions } from "./local-search.ts";
import { layerLocalItemSearch } from "./local-search.ts";
import { loadSearchTokenizer } from "./search-tokenizer.ts";
import { snapshotRevision } from "./snapshot-revision.ts";
import { layerSource } from "./source.ts";

import { fileConfig } from "#__fixtures__/in-process.ts";
import { MATCH_RULE_PAPERS, matchRuleSeed } from "#__fixtures__/match-rules.ts";
import { makeInProcessClient } from "#worker/in-process.ts";
import { NO_SEARCH_TOKENIZER } from "#worker/item-search.ts";

const LIBRARY = hostLibrary();
const root = mkdtempSync(join(tmpdir(), "zotlit-local-search-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const skip =
  LIBRARY === null
    ? ` (skipped: no Search Tokenizer library for ${process.platform} ${process.arch})`
    : "";

const STORED = `select d.itemID, d.libraryID, d.key, d.citationKey, d.modified,
  s.title, s.shortTitle, s.creators, s.venue, s.year
  from replicaSearchItems as d join replicaSearch as s on s.rowid = d.itemID
  order by d.itemID`;

function storedRecords(
  path: string,
  write?: (db: ZoteroDatabase, ids: readonly number[]) => void,
): Record<string, unknown>[] {
  using index = new DatabaseSync(
    join(mkdtempSync(join(root, "parity-")), "search.sqlite"),
    { allowExtension: true },
  );
  loadSearchTokenizer(index, LIBRARY!);
  index.prepare("attach database ? as zotero").run(`file:${path}?mode=ro`);
  const db = connectClient(index);
  prepareLocalSearchRecords(db);
  followLocalSearchIndex(db, { tokenizerVersion: 1, directory: "zotero" });
  for (const _ of writePendingDocuments(db, 7, write));
  return db.all<Record<string, unknown>>(STORED).map((row) => ({
    ...row,
    itemID: Number(row.itemID),
    libraryID: Number(row.libraryID),
  }));
}

function recordsBothWays(path: string) {
  return {
    expected: storedRecords(path),
    built: storedRecords(path, writeLocalSearchRecords),
  };
}

const DATES = [
  "2019-05-00 May 2019",
  "forthcoming",
  "0000-00-00 Spring 2003",
  "2003",
  "",
  "May 5, 1999",
  "1999-12-31 1999-12-31",
  "c. 1850",
  "2019/2020",
  "Winter 87",
  "12/25/2004",
  "Ａ2020",
];
const CREATORS: readonly (readonly (readonly [string, string])[])[] = [
  [["", "World Health Organization"]],
  [["Daniel", "Kahneman"]],
  [
    ["Amos", "Tversky"],
    ["Daniel", "Kahneman"],
    ["", "Cochrane Collaboration"],
  ],
  [["建国", "王"]],
  [["太郎", "山田"]],
  [["", "王建国"]],
  [["\u{a0}Anna\u{3000}", " Müller "]],
  [["John", "Smith"]],
  [["Ｊｏｈｎ", "Ｓｍｉｔｈ"]],
  [],
];
const LANGUAGES = [
  "en",
  "zh",
  "zh-CN",
  "zh-hakka",
  "zh-Hant-TW",
  "ja",
  "jpn",
  "chi",
  "cmn",
  "",
  "x-invalid tag",
  "de-DE",
  "ko",
];
const CITATION_KEYS = [
  "kahneman2011thinking",
  "Müller2019",
  "",
  "ÆSIR_2020",
  "İstanbul1923",
  "wang2015长江",
  "O'Brien:1999",
];

const generatedPapers = (count: number): MatchRulePaper[] =>
  Array.from({ length: count }, (_, i) => ({
    key: `G${String(i).padStart(7, "0")}`,
    itemType: i % 9 === 4 ? "case" : "journalArticle",
    title: `Generated record ${i}: Über Städte ${i % 3 === 0 ? "長江の都市" : "and suburbs"}`,
    creators: CREATORS[i % CREATORS.length]!,
    year: DATES[i % DATES.length]!,
    venue: i % 4 === 0 ? null : `Journal ${i % 5}`,
    court: i % 9 === 4 ? "Supreme Court" : null,
    citationKey: CITATION_KEYS[i % CITATION_KEYS.length]!,
    language: LANGUAGES[i % LANGUAGES.length]!,
  }));

const GENERATED = DATES.length * CREATORS.length * 2;

describe.skipIf(LIBRARY === null)(`the local index${skip}`, () => {
  it("builds each record in SQL as the item lookup builds it", () => {
    using scenario = openScenarioDatabase((sqlite) => sqlite, {
      storage: "temp-directory",
      annotations: true,
    });
    const { expected, built } = recordsBothWays(scenario.path);
    expect(expected.length).toBeGreaterThan(10);
    expect(built).toEqual(expected);
  });

  it("builds the same record in SQL and in TypeScript for generated dates, creators, languages and citation keys", () => {
    const path = join(mkdtempSync(join(root, "generated-")), "zotero.sqlite");
    {
      using db = new DatabaseSync(path);
      createFixtureSchema(db);
      db.exec(matchRuleSeed(generatedPapers(GENERATED)));
    }
    const { expected, built } = recordsBothWays(path);
    expect(expected).toHaveLength(GENERATED);
    expect(new Set(expected.map((record) => record.year)).size).toBeGreaterThan(
      5,
    );
    expect(built).toEqual(expected);
  });
});

function seededDatabase(): string {
  const path = join(mkdtempSync(join(root, "zotero-")), "zotero.sqlite");
  using db = new DatabaseSync(path);
  createFixtureSchema(db);
  db.exec(matchRuleSeed(MATCH_RULE_PAPERS));
  return path;
}

const localConfig = (
  databasePath: string,
  searchIndex: FileReadsConfig["searchIndex"],
): FileReadsConfig => ({ ...fileConfig(databasePath, null), searchIndex });

const openReads = (
  config: FileReadsConfig,
  options: LocalItemSearchOptions = {},
) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      layerSource({ initial: config }).pipe(
        Layer.provideMerge(NodeFileSystem.layer),
      ),
    );
    return yield* makeInProcessClient({
      snapshotRevision,
      itemSearch: layerLocalItemSearch(config, options),
    }).pipe(Effect.provideContext(services));
  });

const subscribedIndexReady = (reads: ZoteroReadsClient) =>
  Effect.gen(function* () {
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
    return ready;
  });

const searchUntilBuilt = (reads: ZoteroReadsClient, query: string) =>
  Effect.gen(function* () {
    const progress: number[] = [];
    for (;;) {
      const ready = yield* subscribedIndexReady(reads);
      const answer = yield* Effect.result(
        reads.SearchItems({ libraryIDs: [1], query, limit: 50 }),
      );
      if (answer._tag === "Success") {
        yield* Fiber.interrupt(ready);
        return { keys: answer.success.map((hit) => hit.item.key), progress };
      }
      if (answer.failure._tag !== "SearchIndexBuilding")
        return yield* Effect.die(answer.failure);
      progress.push(answer.failure.total);
      yield* Fiber.join(ready);
    }
  });

const LIBRARY_ROWS = MATCH_RULE_PAPERS.length;

function mixedDatabase(): string {
  const path = join(mkdtempSync(join(root, "mixed-")), "zotero.sqlite");
  using db = new DatabaseSync(path);
  createFixtureSchema(db);
  db.exec(matchRuleSeed(MATCH_RULE_PAPERS));
  const group = LIBRARY_ROWS + 1;
  const trashed = LIBRARY_ROWS + 2;
  const attachment = LIBRARY_ROWS + 3;
  db.exec(`
    insert into libraries (libraryID, type, version, clientVersion)
      values (2, 'group', 1, 1);
    insert into groups (groupID, libraryID, name, description, version)
      values (7001, 2, 'Urban studies lab', '', 1);
    insert into itemTypes (itemTypeID, typeName) values (3, 'attachment');
    insert into itemDataValues (valueID, value) values
      (9001, 'Urban growth along the Yangtze'),
      (9002, 'Kahneman draft that was deleted'),
      (9003, 'Kahneman lecture slides');
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
      (${group}, 1, '2001-01-01 00:00:00', '2001-01-01 00:00:00', 2, 'GROUP001'),
      (${trashed}, 1, '2001-01-01 00:00:00', '2001-01-01 00:00:00', 1, 'TRASH001'),
      (${attachment}, 3, '2001-01-01 00:00:00', '2001-01-01 00:00:00', 1, 'ATTACH01');
    insert into itemData (itemID, fieldID, valueID) values
      (${group}, 10, 9001), (${trashed}, 10, 9002), (${attachment}, 10, 9003);
    insert into deletedItems (itemID) values (${trashed});
    insert into itemAttachments (itemID, parentItemID, linkMode) values (${attachment}, 1, 1);
  `);
  return path;
}

const keysOf = (
  reads: ZoteroReadsClient,
  query: string,
  libraryIDs: readonly number[],
) =>
  Effect.map(reads.SearchItems({ libraryIDs, query, limit: 50 }), (hits) =>
    hits.map((hit) => hit.item.key),
  );

describe.skipIf(LIBRARY === null)(
  `search of the local Zotero database${skip}`,
  () => {
    it.effect(
      "keeps trashed items and child items out of the local index",
      () =>
        Effect.gen(function* () {
          const databasePath = mixedDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const reads = yield* openReads(
            localConfig(databasePath, { library: LIBRARY!, version: 1, path }),
          );
          const built = yield* searchUntilBuilt(reads, "kahneman");
          expect(new Set(built.progress)).toEqual(new Set([LIBRARY_ROWS + 1]));
          expect(built.keys).not.toContain("TRASH001");
          expect(built.keys).not.toContain("ATTACH01");
          expect(yield* keysOf(reads, "lecture slides", [1])).toEqual([]);
          expect(yield* keysOf(reads, "deleted", [1])).toEqual([]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "answers from the libraries a search names, alone or together",
      () =>
        Effect.gen(function* () {
          const databasePath = mixedDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const reads = yield* openReads(
            localConfig(databasePath, { library: LIBRARY!, version: 1, path }),
          );
          yield* searchUntilBuilt(reads, "yangtze");
          expect(yield* keysOf(reads, "yangtze", [1])).toEqual([]);
          expect(yield* keysOf(reads, "yangtze", [2])).toEqual(["GROUP001"]);
          expect(yield* keysOf(reads, "yangtze", [1, 2])).toEqual(["GROUP001"]);
          expect(yield* keysOf(reads, "kahneman", [2])).toEqual([]);
          expect(
            (yield* keysOf(reads, "kahneman", [1, 2])).slice(0, 1),
          ).toEqual(["GAZZZZZY"]);
        }).pipe(Effect.scoped),
    );

    it.effect.each([
      ["the empty query", ""],
      ["an exact Zotero item key", "GAZZZZZ2"],
    ] as const)(
      "answers %s with the build progress while the index builds, then from the index",
      ([, query]) =>
        Effect.gen(function* () {
          const databasePath = seededDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const reads = yield* openReads(
            localConfig(databasePath, { library: LIBRARY!, version: 1, path }),
          );
          const first = yield* Effect.flip(
            reads.SearchItems({ libraryIDs: [1], query, limit: 50 }),
          );
          expect(first).toMatchObject({
            _tag: "SearchIndexBuilding",
            total: LIBRARY_ROWS,
          });
          const built = yield* searchUntilBuilt(reads, query);
          if (query === "") expect(built.keys.length).toBeGreaterThan(0);
          else expect(built.keys[0]).toBe(query);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "answers with the build progress and no results until the first build ends",
      () =>
        Effect.gen(function* () {
          const databasePath = seededDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const reads = yield* openReads(
            localConfig(databasePath, { library: LIBRARY!, version: 1, path }),
          );
          const first = yield* searchUntilBuilt(reads, "kahneman");
          expect(first.progress.length).toBeGreaterThan(0);
          expect(first.keys.slice(0, 3)).toEqual([
            "GAZZZZZY",
            "GAZZZZZ2",
            "GAZZZZZ3",
          ]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "tells the change feed that the index builds, with its progress, and when it is ready",
      () =>
        Effect.gen(function* () {
          const databasePath = seededDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const reads = yield* openReads(
            localConfig(databasePath, { library: LIBRARY!, version: 1, path }),
          );
          const subscribed = yield* Deferred.make<void>();
          const events = yield* reads.Changes().pipe(
            Stream.tap(() => Deferred.succeed(subscribed, undefined)),
            Stream.filter((event) => event._tag === "search-index"),
            Stream.takeUntil((event) => event.building === null),
            Stream.runCollect,
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* Deferred.await(subscribed);
          yield* searchUntilBuilt(reads, "kahneman");
          const seen = (yield* Fiber.join(events)).map(
            (event) => event.building,
          );
          expect(seen[0]).toEqual({
            done: 0,
            total: MATCH_RULE_PAPERS.length,
          });
          expect(seen.at(-1)).toBeNull();
          expect(seen.slice(1, -1).every((step) => step !== null)).toBe(true);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "answers at once from an index that a search before built for the same database",
      () =>
        Effect.gen(function* () {
          const databasePath = seededDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const config = localConfig(databasePath, {
            library: LIBRARY!,
            version: 1,
            path,
          });
          yield* Effect.scoped(
            Effect.flatMap(openReads(config), (reads) =>
              searchUntilBuilt(reads, "kahneman"),
            ),
          );
          const again = yield* Effect.scoped(
            Effect.flatMap(openReads(config), (reads) =>
              searchUntilBuilt(reads, "kahneman"),
            ),
          );
          expect(again.progress).toEqual([]);
        }),
    );

    it.effect.each([
      [
        "another tokenizer version",
        (path: string, databasePath: string) => ({
          config: localConfig(databasePath, {
            library: LIBRARY!,
            version: 2,
            path,
          }),
        }),
      ],
      [
        "another Zotero data directory",
        (path: string, databasePath: string) => {
          const moved = join(
            mkdtempSync(join(root, "moved-")),
            "zotero.sqlite",
          );
          copyFileSync(databasePath, moved);
          return {
            config: localConfig(moved, { library: LIBRARY!, version: 1, path }),
          };
        },
      ],
      [
        "a missing index file",
        (path: string, databasePath: string) => {
          rmSync(path, { force: true });
          rmSync(`${path}-wal`, { force: true });
          rmSync(`${path}-shm`, { force: true });
          return {
            config: localConfig(databasePath, {
              library: LIBRARY!,
              version: 1,
              path,
            }),
          };
        },
      ],
    ] as const)("builds the index again for %s", ([, change]) =>
      Effect.gen(function* () {
        const databasePath = seededDatabase();
        const path = join(databasePath, "..", "search.sqlite");
        yield* Effect.scoped(
          Effect.flatMap(
            openReads(
              localConfig(databasePath, {
                library: LIBRARY!,
                version: 1,
                path,
              }),
            ),
            (reads) => searchUntilBuilt(reads, "kahneman"),
          ),
        );
        const { config } = change(path, databasePath);
        const again = yield* Effect.scoped(
          Effect.flatMap(openReads(config), (reads) =>
            searchUntilBuilt(reads, "kahneman"),
          ),
        );
        expect(again.progress.length).toBeGreaterThan(0);
        expect(again.keys[0]).toBe("GAZZZZZY");
      }),
    );

    it.effect(
      "finds a paper added in Zotero and drops a removed one after the refresh",
      () =>
        Effect.gen(function* () {
          const databasePath = seededDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const reads = yield* openReads(
            localConfig(databasePath, { library: LIBRARY!, version: 1, path }),
          );
          yield* searchUntilBuilt(reads, "kahneman");
          {
            using db = new DatabaseSync(databasePath);
            db.exec(`update itemDataValues set value = 'Slow Thinking Revisited'
          where valueID = (select valueID from itemData where itemID = 1 and fieldID = 10)`);
            db.exec(`update libraries set clientVersion = clientVersion + 1 where libraryID = 1;
          update items set clientVersion = 2 where itemID = 1`);
            db.exec("delete from items where itemID = 2");
          }
          yield* reads.Refresh();
          const after = yield* searchUntilBuilt(reads, "revisited");
          expect(after.keys).toEqual(["GAZZZZZY"]);
          expect(
            (yield* searchUntilBuilt(reads, "prospect theory")).keys,
          ).not.toContain("GAZZZZZ2");
        }).pipe(Effect.scoped),
    );

    it.effect(
      "tries the local index again at the next refresh after an update fails",
      () =>
        Effect.gen(function* () {
          const databasePath = seededDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const reads = yield* openReads(
            localConfig(databasePath, { library: LIBRARY!, version: 1, path }),
          );
          yield* searchUntilBuilt(reads, "kahneman");
          {
            using db = new DatabaseSync(databasePath);
            db.exec(`update itemDataValues set value = 'Slow Thinking Revisited'
          where valueID = (select valueID from itemData where itemID = 1 and fieldID = 10)`);
            db.exec(`update libraries set clientVersion = clientVersion + 1 where libraryID = 1;
          update items set clientVersion = 2 where itemID = 1`);
          }
          {
            using writer = new DatabaseSync(path);
            writer.exec("begin immediate");
            yield* reads.Refresh();
            yield* Effect.result(
              reads.SearchItems({
                libraryIDs: [1],
                query: "revisited",
                limit: 5,
              }),
            );
            writer.exec("rollback");
          }
          {
            using db = new DatabaseSync(databasePath);
            db.exec(
              "update libraries set clientVersion = clientVersion + 1 where libraryID = 1",
            );
          }
          yield* reads.Refresh();
          const after = yield* searchUntilBuilt(reads, "revisited");
          expect(after.keys).toEqual(["GAZZZZZY"]);
          using reader = indexReader(path);
          expect(
            indexState(reader).records.find((record) => record.itemID === 1),
          ).toMatchObject({ title: "Slow Thinking Revisited" });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "opens the local index again at the next refresh after its open fails",
      () =>
        Effect.gen(function* () {
          const databasePath = seededDatabase();
          const library = join(databasePath, "..", `late${extname(LIBRARY!)}`);
          const reads = yield* openReads(
            localConfig(databasePath, {
              library,
              version: 1,
              path: join(databasePath, "..", "search.sqlite"),
            }),
          );
          expect(
            yield* Effect.flip(
              reads.SearchItems({
                libraryIDs: [1],
                query: "kahneman",
                limit: 10,
              }),
            ),
          ).toMatchObject({ _tag: "SearchIndexIncomplete" });
          copyFileSync(LIBRARY!, library);
          {
            using db = new DatabaseSync(databasePath);
            db.exec(
              "update libraries set clientVersion = clientVersion + 1 where libraryID = 1",
            );
          }
          yield* reads.Refresh();
          expect((yield* searchUntilBuilt(reads, "kahneman")).keys).toContain(
            "GAZZZZZY",
          );
        }).pipe(Effect.scoped),
    );

    it.effect(
      "answers that the search index is not complete, with the reason of the load, when the library does not load",
      () =>
        Effect.gen(function* () {
          const databasePath = seededDatabase();
          const reads = yield* openReads(
            localConfig(databasePath, {
              library: join(root, "missing-library"),
              version: 1,
              path: join(databasePath, "..", "search.sqlite"),
            }),
          );
          const failed = yield* Effect.flip(
            reads.SearchItems({
              libraryIDs: [1],
              query: "kahneman",
              limit: 10,
            }),
          );
          expect(failed).toMatchObject({
            _tag: "SearchIndexIncomplete",
            message: expect.stringContaining("missing-library"),
          });
          expect(yield* reads.SearchIndexStatus()).toMatchObject({
            kind: "failed",
            detail: expect.stringContaining("missing-library"),
          });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "answers that search needs the search component when ZotLit has no library to load",
      () =>
        Effect.gen(function* () {
          const reads = yield* openReads(localConfig(seededDatabase(), null));
          const failed = yield* Effect.flip(
            reads.SearchItems({
              libraryIDs: [1],
              query: "kahneman",
              limit: 10,
            }),
          );
          expect(failed).toMatchObject({
            _tag: "DbUnavailable",
            message: NO_SEARCH_TOKENIZER,
          });
          expect(yield* reads.SearchIndexStatus()).toEqual({
            kind: "pack-absent",
          });
        }).pipe(Effect.scoped),
    );
  },
);

type Form = "highest" | "lowest";

const SAVED = "2026-11-28 10:00:00";

const FUTURE = "2999-01-01 00:00:00";

interface Zotero {
  readonly db: DatabaseSync;
  readonly path: string;
  readonly counters: boolean;
}

const one = <A>(
  db: DatabaseSync,
  query: string,
  ...values: (string | number)[]
) => db.prepare(query).get(...values) as A;

function save(zotero: Zotero, itemIDs: readonly number[], when = SAVED) {
  for (const itemID of itemIDs) {
    if (zotero.counters)
      zotero.db
        .prepare(
          `update libraries set clientVersion = clientVersion + 1
            where libraryID = (select libraryID from items where itemID = ?)`,
        )
        .run(itemID);
    zotero.db
      .prepare(
        `update items set dateModified = ?, clientDateModified = ?, synced = 0${
          zotero.counters
            ? ", clientVersion = (select clientVersion from libraries where libraryID = items.libraryID)"
            : ""
        } where itemID = ?`,
      )
      .run(when, when, itemID);
  }
}

function articles(zotero: Zotero, libraryID: number): number[] {
  return zotero.db
    .prepare(
      `select i.itemID from items as i join itemTypesCombined as t using (itemTypeID)
        where t.typeName = 'journalArticle' and i.libraryID = ?
        and i.itemID not in (select itemID from deletedItems) order by i.itemID`,
    )
    .all(libraryID)
    .map((row) => Number(row.itemID));
}

function setField(
  zotero: Zotero,
  itemID: number,
  [name, value]: readonly [string, string],
) {
  zotero.db
    .prepare(
      "insert into itemDataValues (value) values (?) on conflict (value) do nothing",
    )
    .run(value);
  zotero.db
    .prepare(
      `insert or replace into itemData (itemID, fieldID, valueID) values (?,
        (select fieldID from fieldsCombined where fieldName = ?),
        (select valueID from itemDataValues where value = ?))`,
    )
    .run(itemID, name, value);
}

let keys = 0;

function addItem(
  zotero: Zotero,
  at: number | { readonly libraryID: number; readonly itemID: number },
  title: string,
): number {
  const { libraryID, itemID: wanted } =
    typeof at === "number" ? { libraryID: at, itemID: null } : at;
  keys += 1;
  const { lastInsertRowid } = zotero.db
    .prepare(
      `insert into items (itemID, itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key)
        values (?, (select itemTypeID from itemTypesCombined where typeName = 'journalArticle'), ?, ?, ?, ?, ?)`,
    )
    .run(
      wanted,
      SAVED,
      SAVED,
      SAVED,
      libraryID,
      `NEW${keys.toString(32).toUpperCase().padStart(5, "0")}`,
    );
  const itemID = Number(lastInsertRowid);
  setField(zotero, itemID, ["title", title]);
  save(zotero, [itemID]);
  return itemID;
}

function erase(zotero: Zotero, itemID: number) {
  const { libraryID } = one<{ libraryID: number }>(
    zotero.db,
    "select libraryID from items where itemID = ?",
    itemID,
  );
  zotero.db
    .prepare(
      `delete from items where itemID in (
        select itemID from itemAnnotations where parentItemID in
          (select itemID from itemAttachments where parentItemID = ?)
        union select itemID from itemAttachments where parentItemID = ?
        union select itemID from itemNotes where parentItemID = ?
        union select ?)`,
    )
    .run(itemID, itemID, itemID, itemID);
  if (zotero.counters)
    zotero.db
      .prepare(
        "update libraries set clientVersion = clientVersion + 1 where libraryID = ?",
      )
      .run(libraryID);
}

function trash(zotero: Zotero, itemID: number) {
  zotero.db
    .prepare(
      "update items set synced = 0, clientDateModified = ?, dateModified = ? where itemID = ?",
    )
    .run(SAVED, SAVED, itemID);
  zotero.db
    .prepare("insert or ignore into deletedItems (itemID) values (?)")
    .run(itemID);
}

function restore(zotero: Zotero, itemID: number) {
  zotero.db.prepare("delete from deletedItems where itemID = ?").run(itemID);
  save(zotero, [itemID]);
}

function renameCreator(zotero: Zotero, itemID: number, lastName: string) {
  zotero.db
    .prepare(
      "insert or ignore into creators (firstName, lastName, fieldMode) values ('Ada', ?, 0)",
    )
    .run(lastName);
  zotero.db
    .prepare(
      `update itemCreators set creatorID = (select creatorID from creators
        where firstName = 'Ada' and lastName = ? and fieldMode = 0)
        where itemID = ? and orderIndex = 0`,
    )
    .run(lastName, itemID);
  save(zotero, [itemID]);
}

function addNote(
  zotero: Zotero,
  parentItemID: number,
  itemID: number | null = null,
) {
  keys += 1;
  const { lastInsertRowid } = zotero.db
    .prepare(
      `insert into items (itemID, itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key)
        values (?, (select itemTypeID from itemTypesCombined where typeName = 'note'), ?, ?, ?, 1, ?)`,
    )
    .run(
      itemID,
      SAVED,
      SAVED,
      SAVED,
      `NOTE${keys.toString(32).toUpperCase().padStart(4, "0")}`,
    );
  zotero.db
    .prepare(
      "insert into itemNotes (itemID, parentItemID, note, title) values (?, ?, '<p>Reading note</p>', 'Reading note')",
    )
    .run(Number(lastInsertRowid), parentItemID);
  save(zotero, [Number(lastInsertRowid)]);
}

function tagAndFile(zotero: Zotero, itemID: number) {
  zotero.db
    .prepare("insert or ignore into tags (name) values ('to read')")
    .run();
  zotero.db
    .prepare(
      "insert or ignore into itemTags (itemID, tagID, type) values (?, (select tagID from tags where name = 'to read'), 0)",
    )
    .run(itemID);
  zotero.db
    .prepare(
      `insert or ignore into collectionItems (collectionID, itemID)
        select collectionID, ? from collections where libraryID = 1 order by collectionID limit 1`,
    )
    .run(itemID);
  save(zotero, [itemID]);
}

const afterRestart = (zotero: Zotero) =>
  one<{ itemID: number }>(
    zotero.db,
    "select max(itemID) + 1 as itemID from items",
  ).itemID;

const idRows = (zotero: Zotero) =>
  one<{ last: number; count: number }>(
    zotero.db,
    "select max(itemID) as last, count(*) as count from items",
  );

const childless = (zotero: Zotero) =>
  articles(zotero, 1).filter(
    (itemID) =>
      one<{ count: number }>(
        zotero.db,
        `select (select count(*) from itemAttachments where parentItemID = ?)
          + (select count(*) from itemNotes where parentItemID = ?) as count`,
        itemID,
        itemID,
      ).count === 0,
  );

function moveToGroup(zotero: Zotero, itemID: number) {
  const { title } = one<{ title: string }>(
    zotero.db,
    `select v.value as title from itemData as d join itemDataValues as v using (valueID)
      where d.itemID = ? and d.fieldID = (select fieldID from fieldsCombined where fieldName = 'title')`,
    itemID,
  );
  addItem(zotero, SCENARIO_LIBRARIES.group.libraryID, title);
  erase(zotero, itemID);
}

const FTS_STATE = `select (select group_concat(id || ':' || hex(block)) from replicaSearch_data) as data,
  (select group_concat(id || ':' || c0 || c1 || c2 || c3 || c4) from replicaSearch_content) as content`;

function indexReader(path: string): DatabaseSync {
  const reader = new DatabaseSync(path, { allowExtension: true });
  loadSearchTokenizer(reader, LIBRARY!);
  return reader;
}

function indexRecords(reader: DatabaseSync) {
  return reader
    .prepare(STORED)
    .all()
    .map((row) => ({
      ...row,
      itemID: Number(row.itemID),
      libraryID: Number(row.libraryID),
    }));
}

function indexState(reader: DatabaseSync) {
  reader.exec(
    "insert into replicaSearch (replicaSearch) values ('integrity-check')",
  );
  return {
    records: indexRecords(reader),
    fts: reader.prepare(FTS_STATE).get(),
  };
}

interface Probe {
  readonly query: string;
  readonly key: string;
  readonly found: boolean;
}

function probeOf(zotero: Zotero, itemID: number, found: boolean): Probe {
  const { key, title } = one<{ key: string; title: string }>(
    zotero.db,
    `select i.key, v.value as title from items as i
      join itemData as d on d.itemID = i.itemID
      and d.fieldID = (select fieldID from fieldsCombined where fieldName = 'title')
      join itemDataValues as v on v.valueID = d.valueID where i.itemID = ?`,
    itemID,
  );
  return { query: title, key, found };
}

interface ChangeCase {
  readonly steps: readonly ((zotero: Zotero) => Probe | void)[];
  readonly comparesOn?: readonly Form[];
  readonly large?: true;
  readonly writes?: readonly (readonly string[])[];
}

function changedFields(
  before: readonly Record<string, unknown>[],
  after: readonly Record<string, unknown>[],
): string[][] {
  const kept = new Map(before.map((record) => [record.itemID, record]));
  return after.flatMap((record) => {
    const old = kept.get(record.itemID);
    if (old === undefined) return [["added"]];
    const fields = Object.keys(record).filter(
      (name) => !isDeepStrictEqual(old[name], record[name]),
    );
    return fields.length === 0 ? [] : [fields];
  });
}

const trashed = { itemID: 0 };

const reused = { itemIDs: [] as number[] };

const CHANGES: Readonly<Record<string, ChangeCase>> = {
  "an edited title": {
    steps: [
      (zotero) => {
        const itemID = articles(zotero, 1)[1];
        setField(zotero, itemID!, ["title", "Slow Thinking Revisited"]);
        save(zotero, [itemID!]);
        return probeOf(zotero, itemID!, true);
      },
    ],
  },
  "a new item": {
    steps: [
      (zotero) =>
        probeOf(
          zotero,
          addItem(zotero, 1, "Urban heat islands in river deltas"),
          true,
        ),
    ],
  },
  "an import of 300 items, which the first search waits for": {
    steps: [
      (zotero) => {
        zotero.db.exec("begin");
        let last = 0;
        for (let i = 0; i < 300; i++)
          last = addItem(zotero, 1, `Small import of a field study ${i}`);
        zotero.db.exec("commit");
        return probeOf(zotero, last, true);
      },
    ],
  },
  "an item moved to the trash and restored": {
    steps: [
      (zotero) => {
        trashed.itemID = articles(zotero, 1)[1]!;
        trash(zotero, trashed.itemID);
        return probeOf(zotero, trashed.itemID, false);
      },
      (zotero) => {
        restore(zotero, trashed.itemID);
        return probeOf(zotero, trashed.itemID, true);
      },
    ],
  },
  "an item moved to the trash and the trash emptied": {
    steps: [
      (zotero) => {
        trashed.itemID = articles(zotero, 1)[3]!;
        trash(zotero, trashed.itemID);
      },
      (zotero) => erase(zotero, trashed.itemID),
    ],
    comparesOn: ["lowest"],
  },
  "a deleted item": {
    steps: [
      (zotero) => {
        const itemID = articles(zotero, 1)[2]!;
        const probe = probeOf(zotero, itemID, false);
        erase(zotero, itemID);
        return probe;
      },
    ],
  },
  "a creator edit": {
    steps: [
      (zotero) => renameCreator(zotero, articles(zotero, 1)[0]!, "Lovelace"),
    ],
  },
  "a changed citation key": {
    steps: [
      (zotero) => {
        const [itemID] = articles(zotero, 1);
        setField(zotero, itemID!, ["citationKey", "lovelace1843notes"]);
        save(zotero, [itemID!]);
      },
    ],
  },
  "a child note added": {
    steps: [(zotero) => addNote(zotero, articles(zotero, 1)[0]!)],
    writes: [],
  },
  "a tag and a collection added": {
    steps: [(zotero) => tagAndFile(zotero, articles(zotero, 1)[0]!)],
    writes: [["modified"]],
  },
  "an item moved to another library": {
    steps: [(zotero) => moveToGroup(zotero, articles(zotero, 1)[0]!)],
  },
  "a removed group library": {
    steps: [
      (zotero) => {
        zotero.db
          .prepare("delete from libraries where libraryID = ?")
          .run(SCENARIO_LIBRARIES.group.libraryID);
      },
    ],
    comparesOn: ["lowest"],
  },
  "an import of 700 items": {
    steps: [
      (zotero) => {
        zotero.db.exec("begin");
        for (let i = 0; i < 700; i++)
          addItem(zotero, 1, `Imported field study ${i}`);
        zotero.db.exec("commit");
      },
    ],
    large: true,
  },
  "two edits in one second": {
    steps: [
      (zotero) => {
        const [first] = articles(zotero, 1);
        setField(zotero, first!, ["title", "First edit of the second"]);
        save(zotero, [first!]);
      },
      (zotero) => {
        const [first, second] = articles(zotero, 1);
        setField(zotero, first!, ["title", "Second edit of the same item"]);
        setField(zotero, second!, [
          "title",
          "Edit of another item in the same second",
        ]);
        save(zotero, [first!, second!]);
      },
    ],
  },
  "an edit after an item saved with a clock in the future": {
    steps: [
      (zotero) => save(zotero, [articles(zotero, 1)[0]!], FUTURE),
      (zotero) => {
        const itemID = articles(zotero, 1)[1]!;
        setField(zotero, itemID, [
          "title",
          "Edited after a date in the future",
        ]);
        save(
          zotero,
          [itemID],
          DateTime.formatIso(DateTime.nowUnsafe())
            .slice(0, 19)
            .replace("T", " "),
        );
        return probeOf(zotero, itemID, true);
      },
    ],
  },
  "the newest item deleted and its ID given to a child note after a restart": {
    steps: [
      (zotero) => {
        reused.itemIDs = [addItem(zotero, 1, "Field notes on river towns")];
      },
      (zotero) => {
        const [newest] = reused.itemIDs;
        const before = idRows(zotero);
        const probe = probeOf(zotero, newest!, false);
        erase(zotero, newest!);
        addNote(zotero, articles(zotero, 1)[0]!, afterRestart(zotero));
        expect(idRows(zotero)).toEqual(before);
        return probe;
      },
    ],
  },
  "the newest item deleted and its ID given to a new item after a restart": {
    steps: [
      (zotero) => {
        reused.itemIDs = [addItem(zotero, 1, "Field notes on river towns")];
      },
      (zotero) => {
        const [newest] = reused.itemIDs;
        const before = idRows(zotero);
        erase(zotero, newest!);
        const added = addItem(
          zotero,
          { libraryID: 1, itemID: afterRestart(zotero) },
          "Harbour cities after the restart",
        );
        expect([added, idRows(zotero)]).toEqual([newest, before]);
        return probeOf(zotero, added, true);
      },
    ],
  },
  "the two newest items and one in the middle deleted, and two items and a child note added after a restart":
    {
      steps: [
        (zotero) => {
          const [gap, ...newest] = [0, 1, 2].map((i) =>
            addItem(zotero, 1, `Study of a delta town ${i}`),
          );
          erase(zotero, gap!);
          reused.itemIDs = newest;
        },
        (zotero) => {
          const before = idRows(zotero);
          const middle = childless(zotero)[1]!;
          const probe = probeOf(zotero, middle, false);
          for (const itemID of [...reused.itemIDs, middle])
            erase(zotero, itemID);
          const book = addItem(
            zotero,
            { libraryID: 1, itemID: afterRestart(zotero) },
            "Harbour cities after the restart",
          );
          addItem(
            zotero,
            { libraryID: 1, itemID: afterRestart(zotero) },
            "Canal towns after the restart",
          );
          addNote(zotero, book, afterRestart(zotero));
          expect(idRows(zotero)).toEqual(before);
          return probe;
        },
      ],
    },
  "items deleted and added after a restart with the same number, highest ID and sum of item IDs":
    {
      steps: [
        (zotero) => {
          const added = Array.from({ length: 7 }, (_, i) =>
            addItem(zotero, 1, `Survey of a market town ${i}`),
          );
          for (const itemID of added.slice(2, 5)) erase(zotero, itemID);
          reused.itemIDs = added;
        },
        (zotero) => {
          const ids = reused.itemIDs;
          const sum = () =>
            one<{ sum: number }>(
              zotero.db,
              "select sum(itemID) as sum from items",
            ).sum;
          const before = [idRows(zotero), sum()];
          const probe = probeOf(zotero, ids[1]!, false);
          erase(zotero, ids[5]!);
          erase(zotero, ids[6]!);
          const again = ids
            .slice(2)
            .map((itemID) =>
              addItem(
                zotero,
                { libraryID: 1, itemID },
                `Survey after the restart ${itemID}`,
              ),
            );
          for (const itemID of [ids[1]!, again[1]!, again[3]!])
            erase(zotero, itemID);
          expect([idRows(zotero), sum()]).toEqual(before);
          return probe;
        },
      ],
    },
  "a restored backup": {
    steps: [
      (zotero) => {
        zotero.db.prepare("vacuum into ?").run(`${zotero.path}.backup`);
        for (const itemID of articles(zotero, 1).slice(0, 3)) {
          setField(zotero, itemID, [
            "title",
            `Edited after the backup ${itemID}`,
          ]);
          save(zotero, [itemID]);
        }
        addItem(zotero, 1, "Added after the backup");
      },
      (zotero) => copyFileSync(`${zotero.path}.backup`, zotero.path),
    ],
    comparesOn: ["highest", "lowest"],
  },
};

const FORMS = [
  ["Zotero 10", "highest"],
  ["Zotero 9", "lowest"],
] as const satisfies readonly (readonly [string, Form])[];

const changeCases = FORMS.flatMap(([version, form]) =>
  Object.entries(CHANGES).map(
    ([name, change]) => [`${version}: ${name}`, form, change] as const,
  ),
);

describe.skipIf(LIBRARY === null)(`a change in Zotero${skip}`, () => {
  it.effect.each(changeCases)(
    "gives the index of a fresh build for %s",
    ([, form, change]) =>
      Effect.gen(function* () {
        using scenario = openScenarioDatabase((sqlite) => sqlite, {
          storage: "temp-directory",
          layout: form,
        });
        scenario.sqlite.exec("pragma foreign_keys = on");
        const zotero: Zotero = {
          db: scenario.sqlite,
          path: scenario.path,
          counters: form === "highest",
        };
        const path = join(scenario.path, "..", "search.sqlite");
        const drains = yield* SubscriptionRef.make(0);
        const reads = yield* openReads(
          localConfig(scenario.path, { library: LIBRARY!, version: 1, path }),
          {
            onDrain: (phase) =>
              SubscriptionRef.update(drains, (open) =>
                phase === "started" ? open + 1 : open - 1,
              ),
          },
        );
        const drained = SubscriptionRef.changes(drains).pipe(
          Stream.filter((open) => open === 0),
          Stream.runHead,
        );
        yield* searchUntilBuilt(reads, "");
        using reader = indexReader(path);
        const building = yield* Ref.make<unknown[]>([]);
        yield* reads.Changes().pipe(
          Stream.filter((event) => event._tag === "search-index"),
          Stream.runForEach((event) =>
            Ref.update(building, (seen) => [...seen, event.building]),
          ),
          Effect.forkScoped({ startImmediately: true }),
        );
        const waits = change.large || change.comparesOn?.includes(form);
        for (const step of change.steps) {
          const before = indexState(reader);
          const probe = step(zotero);
          expect(
            probe === undefined ||
              probe.found ||
              before.records.some((record) =>
                isDeepStrictEqual(
                  [Reflect.get(record, "key"), Reflect.get(record, "title")],
                  [probe.key, probe.query],
                ),
              ),
          ).toBe(true);
          yield* reads.Refresh();
          const answer = yield* Effect.result(
            reads.SearchItems({
              libraryIDs: [1],
              query: probe?.query ?? "",
              limit: 50,
            }),
          );
          if (answer._tag === "Failure")
            yield* Ref.update(building, (seen) => [...seen, answer.failure]);
          const found =
            answer._tag === "Success" &&
            answer.success.some((hit) => hit.item.key === probe?.key);
          expect([probe?.query, found]).toEqual([
            probe?.query,
            probe?.found ?? false,
          ]);
          const expected = storedRecords(scenario.path);
          if (waits) yield* drained;
          else expect(SubscriptionRef.getUnsafe(drains)).toBe(0);
          const after = indexState(reader);
          for (let flush = 0; flush < 200; flush++) yield* Effect.yieldNow;
          expect(after.records).toEqual(expected);
          expect(
            change.writes === undefined || [
              isDeepStrictEqual(after.fts, before.fts),
              changedFields(before.records, after.records),
            ],
          ).toEqual(change.writes === undefined || [true, change.writes]);
        }
        const seen = yield* Ref.get(building);
        if (change.comparesOn?.includes(form))
          expect(seen.some((step) => step !== null)).toBe(true);
        else expect(seen).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "marks the start and the end of each background build and update of the index, and none for a small change",
    () =>
      Effect.gen(function* () {
        using scenario = openScenarioDatabase((sqlite) => sqlite, {
          storage: "temp-directory",
        });
        const zotero: Zotero = {
          db: scenario.sqlite,
          path: scenario.path,
          counters: true,
        };
        const path = join(scenario.path, "..", "search.sqlite");
        const phases: string[] = [];
        const drains = yield* SubscriptionRef.make(0);
        const reads = yield* openReads(
          localConfig(scenario.path, { library: LIBRARY!, version: 1, path }),
          {
            onDrain: (phase) =>
              Effect.andThen(
                Effect.sync(() => phases.push(phase)),
                SubscriptionRef.update(drains, (open) =>
                  phase === "started" ? open + 1 : open - 1,
                ),
              ),
          },
        );
        const drained = SubscriptionRef.changes(drains).pipe(
          Stream.filter((open) => open === 0),
          Stream.runHead,
        );
        const search = (query: string) =>
          Effect.result(
            reads.SearchItems({ libraryIDs: [1], query, limit: 50 }),
          );
        const importItems = (count: number, title: string) => {
          zotero.db.exec("begin");
          for (let i = 0; i < count; i++) addItem(zotero, 1, `${title} ${i}`);
          zotero.db.exec("commit");
        };

        yield* searchUntilBuilt(reads, "");
        yield* drained;
        expect(phases).toEqual(["started", "ended"]);

        const [first] = articles(zotero, 1);
        setField(zotero, first!, ["title", "A small edit"]);
        save(zotero, [first!]);
        yield* reads.Refresh();
        yield* search("small edit");
        expect(phases).toEqual(["started", "ended"]);

        importItems(700, "Imported field study");
        yield* reads.Refresh();
        yield* search("Imported");
        yield* drained;
        expect(phases.slice(2)).toEqual(["started", "ended"]);

        importItems(700, "Second import");
        yield* reads.Refresh();
        yield* search("Second");
        importItems(700, "Third import");
        yield* reads.Refresh();
        yield* search("Third");
        yield* drained;
        const later = phases.slice(4);
        expect(later.filter((phase) => phase === "started")).toHaveLength(2);
        expect(later.filter((phase) => phase === "ended")).toHaveLength(2);
      }).pipe(Effect.scoped),
  );

  it.each([
    ["the first build", 0],
    ["an update of more than one batch", 700],
  ] as const)(
    "continues %s across a change in Zotero, from the rows it has written",
    (_, imported) => {
      using scenario = openScenarioDatabase((sqlite) => sqlite, {
        storage: "temp-directory",
      });
      const zotero: Zotero = {
        db: scenario.sqlite,
        path: scenario.path,
        counters: true,
      };
      zotero.db.exec("begin");
      for (let i = 0; i < 1000; i++)
        addItem(zotero, 1, `Field study before the index ${i}`);
      zotero.db.exec("commit");
      using index = new DatabaseSync(
        join(scenario.path, "..", "search.sqlite"),
        { allowExtension: true },
      );
      loadSearchTokenizer(index, LIBRARY!);
      const follow = () => {
        index
          .prepare("attach database ? as zotero")
          .run(`file:${scenario.path}?mode=ro`);
        const db = connectClient(index);
        prepareLocalSearchRecords(db);
        return {
          db,
          next: followLocalSearchIndex(db, {
            tokenizerVersion: 1,
            directory: "zotero",
          }),
        };
      };
      const batch = (db: ZoteroDatabase, next: LocalSearchFollow) =>
        next._tag === "update"
          ? writeLocalSearchChanges(db, 320)
          : (writePendingDocuments(db, 320, writeLocalSearchRecords).next()
              .value ?? 0);
      const drain = (db: ZoteroDatabase, next: LocalSearchFollow) => {
        while (batch(db, next) > 0);
        if (next._tag === "update") storeLocalSearchMark(db, next.mark);
        index.exec("detach database zotero");
      };
      if (imported > 0) {
        const { db, next } = follow();
        drain(db, next);
        zotero.db.exec("begin");
        for (let i = 0; i < imported; i++)
          addItem(zotero, 1, `Imported field study ${i}`);
        zotero.db.exec("commit");
      }
      const started = follow();
      expect(batch(started.db, started.next)).toBe(320);
      index.exec("detach database zotero");
      const [itemID] = articles(zotero, 1);
      setField(zotero, itemID!, ["title", "Edited between two batches"]);
      save(zotero, [itemID!]);
      const resumed = follow();
      expect(resumed.next).toMatchObject(
        imported === 0
          ? { _tag: "build", done: 320 }
          : { _tag: "update", changes: imported + 1 },
      );
      drain(resumed.db, resumed.next);
      expect(indexState(index).records).toEqual(storedRecords(scenario.path));
    },
  );

  const zotero9 = (
    scenario: { sqlite: DatabaseSync; path: string },
    counters = false,
  ) => {
    const zotero: Zotero = {
      db: scenario.sqlite,
      path: scenario.path,
      counters,
    };
    const path = join(scenario.path, "..", "search.sqlite");
    const index = new DatabaseSync(path, { allowExtension: true });
    loadSearchTokenizer(index, LIBRARY!);
    const refresh = (now: string) => {
      index
        .prepare("attach database ? as zotero")
        .run(`file:${scenario.path}?mode=ro`);
      const db = connectClient(index);
      prepareLocalSearchRecords(db);
      const next = followLocalSearchIndex(
        db,
        { tokenizerVersion: 1, directory: "zotero" },
        toInstant(DateTime.makeUnsafe(now)),
      );
      const candidates = index
        .prepare("select itemID from temp.localSearchChanges")
        .all()
        .map((row) => Number(row.itemID));
      const kept = indexRecords(index).length;
      if (next._tag === "update") {
        while (writeLocalSearchChanges(db, 320) > 0);
        storeLocalSearchMark(db, next.mark);
      } else
        for (const _ of writePendingDocuments(
          db,
          320,
          writeLocalSearchRecords,
        ));
      index.exec("detach database zotero");
      return { next, candidates, kept };
    };
    return { zotero, path, index, refresh };
  };

  it("compares a Zotero 9 item with a date in the future at each refresh without a write to the index", () => {
    using scenario = openScenarioDatabase((sqlite) => sqlite, {
      storage: "temp-directory",
      layout: "lowest",
    });
    const { zotero, path, index, refresh } = zotero9(scenario);
    using _index = index;
    const [future] = articles(zotero, 1);
    save(zotero, [future!], FUTURE);
    refresh("2030-01-01T00:00:00Z");
    using observer = new DatabaseSync(path);
    const version = () =>
      observer.prepare("pragma data_version").get()?.data_version;
    const before = version();
    for (const now of ["2030-01-02T00:00:00Z", "2030-01-03T00:00:00Z"]) {
      const { next, candidates } = refresh(now);
      expect(next).toMatchObject({ _tag: "update", mark: null });
      expect(candidates).toContain(future);
    }
    expect(version()).toBe(before);
  });

  it("heals a Zotero 9 index that stores a date in the future at the next refresh, without a new build", () => {
    using scenario = openScenarioDatabase((sqlite) => sqlite, {
      storage: "temp-directory",
      layout: "lowest",
    });
    const { zotero, index, refresh } = zotero9(scenario);
    using _index = index;
    const [future, edited] = articles(zotero, 1);
    save(zotero, [future!], FUTURE);
    refresh("3000-01-01T00:00:00Z");
    const indexed = indexRecords(index).length;
    setField(zotero, edited!, [
      "title",
      "Edited after the clock was set right",
    ]);
    save(zotero, [edited!], "2030-01-02 00:00:00");
    expect(refresh("2030-01-03T00:00:00Z")).toMatchObject({
      next: { _tag: "build", done: 0 },
      kept: indexed,
    });
    expect(indexRecords(index)).toEqual(storedRecords(scenario.path));
    expect(refresh("2030-01-04T00:00:00Z").next).toMatchObject({
      _tag: "update",
      mark: null,
    });
  });

  it.each(FORMS)(
    "heals a %s index with a mark of the item IDs and the row count only at the next refresh, without a new build",
    (_, form) => {
      using scenario = openScenarioDatabase((sqlite) => sqlite, {
        storage: "temp-directory",
        layout: form,
      });
      const { zotero, path, index, refresh } = zotero9(
        scenario,
        form === "highest",
      );
      using _index = index;
      const newest = addItem(zotero, 1, "Field notes on river towns");
      save(zotero, [articles(zotero, 1)[1]!], "2026-11-28 11:00:00");
      refresh("2030-01-01T00:00:00Z");
      erase(zotero, newest);
      addNote(zotero, articles(zotero, 1)[0]!, afterRestart(zotero));
      const { last, count } = idRows(zotero);
      const mark = zotero.counters
        ? {
            counters: zotero.db
              .prepare(
                "select libraryID, clientVersion from libraries order by libraryID",
              )
              .all()
              .map((row) => [Number(row.libraryID), Number(row.clientVersion)]),
            rows: [last, count],
          }
        : {
            modified: one<{ modified: string }>(
              zotero.db,
              "select max(clientDateModified) as modified from items",
            ).modified,
            rows: [last, count],
          };
      index
        .prepare("update localSearchSource set value = ? where key = 'changes'")
        .run(JSON.stringify(mark));
      expect(indexRecords(index).map((record) => record.itemID)).toContain(
        newest,
      );
      expect(refresh("2030-01-02T00:00:00Z")).toMatchObject({
        next: { _tag: "update" },
        candidates: expect.arrayContaining([newest]),
      });
      expect(indexRecords(index)).toEqual(storedRecords(scenario.path));
      using observer = new DatabaseSync(path);
      const version = () =>
        observer.prepare("pragma data_version").get()?.data_version;
      const before = version();
      expect(refresh("2030-01-03T00:00:00Z").next).toMatchObject({
        _tag: "update",
        mark: null,
      });
      expect(version()).toBe(before);
    },
  );

  it.effect.each(FORMS)(
    "starts a session with an unchanged %s library without a write to the index",
    ([, form]) =>
      Effect.gen(function* () {
        using scenario = openScenarioDatabase((sqlite) => sqlite, {
          storage: "temp-directory",
          layout: form,
        });
        const path = join(scenario.path, "..", "search.sqlite");
        const config = localConfig(scenario.path, {
          library: LIBRARY!,
          version: 1,
          path,
        });
        yield* Effect.scoped(
          Effect.flatMap(openReads(config), (reads) =>
            searchUntilBuilt(reads, ""),
          ),
        );
        using observer = new DatabaseSync(path);
        const version = () =>
          observer.prepare("pragma data_version").get()?.data_version;
        const before = version();
        const again = yield* Effect.scoped(
          Effect.flatMap(openReads(config), (reads) =>
            Effect.andThen(
              reads.Refresh(),
              searchUntilBuilt(reads, "kahneman"),
            ),
          ),
        );
        expect(again.progress).toEqual([]);
        expect(version()).toBe(before);
      }),
  );
});
