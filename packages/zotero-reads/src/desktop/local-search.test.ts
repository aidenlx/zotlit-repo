import type {
  FileReadsConfig,
  SearchIndexState,
  ZoteroReadsClient,
} from "#contract/rpc.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import type { FileSystem } from "effect";
import {
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  PlatformError,
  Stream,
  SubscriptionRef,
} from "effect";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { afterAll } from "vitest";

import type { ZoteroWriteDatabase } from "@zotlit/db";
import { readDatabaseLayout } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import {
  UNIT_RANGE,
  writePendingSearchRecords,
} from "@zotlit/db/__fixtures__/internals";
import {
  computeLastActivity,
  readLibraryItemIDs,
} from "@zotlit/db/__fixtures__/library-reads";
import { connectClient } from "@zotlit/db/client/node";
import type { LocalSearchFollow } from "@zotlit/db/search";
import {
  followLocalSearchIndex,
  writeLocalSearchStep,
  writeLocalUnitStep,
} from "@zotlit/db/search";
import { layerNodeFileSystemWith } from "@zotlit/obsidian-desktop/__fixtures__/node-file-system.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { ZOTERO_DB_READ_TEMP_PREFIX } from "@zotlit/plugin-kernel/constants.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { LocalItemSearchOptions } from "./local-search.ts";
import { layerLocalItemSearch } from "./local-search.ts";
import { loadSearchTokenizer } from "./search-tokenizer.ts";
import { snapshotRevision } from "./snapshot-revision.ts";
import { layerSource } from "./source.ts";

import { damageFile } from "#__fixtures__/damage-file.ts";
import { endsRows, unpairedRows } from "#__fixtures__/ends-rows.ts";
import {
  findIn,
  findJobs,
  findRequest,
  findsBuilt,
} from "#__fixtures__/find-jobs.ts";
import { fileConfig } from "#__fixtures__/in-process.ts";
import { MATCH_RULE_PAPERS, matchRuleSeed } from "#__fixtures__/match-rules.ts";
import {
  UNIT_LIBRARY_ITEMS,
  unitLibrarySeed,
} from "#__fixtures__/unit-library.ts";
import { makeInProcessClient } from "#worker/in-process.ts";

const LIBRARY = hostLibrary();
const root = mkdtempSync(join(tmpdir(), "zotlit-local-search-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const skip =
  LIBRARY === null
    ? ` (skipped: no Search Tokenizer library for ${process.platform} ${process.arch})`
    : "";

const STORED = `select d.itemID, d.libraryID, d.key, d.citationKey, d.modified, d.activity,
  s.title, s.shortTitle, s.creators, s.venue, s.year
  from itemIndexItems as d join itemIndex as s on s.rowid = d.itemID
  order by d.itemID`;

const KEY_INDEXES = [
  "itemIndexActivity",
  "itemIndexCitationKeys",
  "itemIndexItemKeys",
  "itemIndexModified",
];

const keyIndexes = (index: DatabaseSync) =>
  index
    .prepare(
      "select name from sqlite_master where type = 'index' and tbl_name = 'itemIndexItems' and sql is not null order by name",
    )
    .all()
    .map((row) => row["name"]);

function layoutOf(path: string) {
  using copy = new DatabaseSync(path, { readOnly: true });
  return readDatabaseLayout(connectClient(copy));
}

const UNITS = `select u.itemID, u.kind, u.parentItemID, u.libraryID, u.key,
  (select group_concat(t.col || ':' || t.term, ' ' order by t.col, t."offset")
    from temp.unitTerms as t where t.doc = u.itemID) as terms
  from unitIndexUnits as u order by u.itemID, u.kind`;

function unitRows(index: DatabaseSync): Record<string, unknown>[] {
  index.exec(
    "create virtual table if not exists temp.unitTerms using fts5vocab(main, unitIndex, instance)",
  );
  const ends = endsRows((text) => index.prepare(text).all(), "unit");
  return index
    .prepare(UNITS)
    .all()
    .map((row) => ({
      ...row,
      ends: ends.get(Number(row.itemID)),
      itemID: Number(row.itemID),
      parentItemID: Number(row.parentItemID),
      libraryID: Number(row.libraryID),
    }));
}

function storedIndex(path: string) {
  using index = new DatabaseSync(":memory:", { allowExtension: true });
  loadSearchTokenizer(index, LIBRARY!);
  index.prepare("attach database ? as zotero").run(`file:${path}?mode=ro`);
  const db = connectClient(index);
  followLocalSearchIndex(db, {
    tokenizerVersion: 1,
    directory: "zotero",
    file: "zotero",
    layout: layoutOf(path),
  });
  while (db.transaction((tx) => writePendingSearchRecords(tx, 7)) > 0);
  while (writeLocalUnitStep(db) > 0);
  return {
    records: db.all<Record<string, unknown>>(STORED).map((row) => ({
      ...row,
      itemID: Number(row.itemID),
      libraryID: Number(row.libraryID),
    })),
    units: unitRows(index),
    itemEnds: endsRows((text) => index.prepare(text).all(), "item"),
  };
}

const storedRecords = (path: string) => storedIndex(path).records;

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
  fileSystem: Layer.Layer<FileSystem.FileSystem> = NodeFileSystem.layer,
  options?: LocalItemSearchOptions,
) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      layerSource({ initial: config }).pipe(Layer.provideMerge(fileSystem)),
    );
    return yield* makeInProcessClient({
      snapshotRevision,
      itemSearch: layerLocalItemSearch(config, options),
      queryJobs: findJobs,
    }).pipe(Effect.provideContext(services));
  });

const subscribedIndexReady = (reads: ZoteroReadsClient) =>
  Effect.gen(function* () {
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
    return ready;
  });

const built = (step: { _tag: string }) =>
  step._tag === "Building" || step._tag === "SearchIndexBuilding";

const draining = (state: SearchIndexState) =>
  state._tag === "Building" || (state._tag === "Ready" && state.updating);

const drainsOf = (reads: ZoteroReadsClient) =>
  Effect.gen(function* () {
    const phases: string[] = [];
    const ended = yield* SubscriptionRef.make(0);
    const running = yield* SubscriptionRef.make(false);
    const subscribed = yield* Deferred.make<void>();
    yield* reads.Changes().pipe(
      Stream.tap(() => Deferred.succeed(subscribed, undefined)),
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          if (event._tag !== "search-index") return;
          const now = draining(event.state);
          if (now === (yield* SubscriptionRef.get(running))) return;
          phases.push(now ? "started" : "ended");
          if (!now) yield* SubscriptionRef.update(ended, (count) => count + 1);
          yield* SubscriptionRef.set(running, now);
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* Deferred.await(subscribed);
    const endedAt = (count: number) =>
      SubscriptionRef.changes(ended).pipe(
        Stream.filter((seen) => seen >= count),
        Stream.runHead,
      );
    const drained = Effect.gen(function* () {
      for (;;) {
        const ended = yield* subscribedIndexReady(reads);
        const searchIndexStatus = yield* reads.SearchIndexStatus();
        if (!draining(searchIndexStatus)) return yield* Fiber.interrupt(ended);
        yield* Fiber.join(ended);
      }
    }).pipe(
      Effect.andThen(
        SubscriptionRef.changes(running).pipe(
          Stream.filter((now) => !now),
          Stream.runHead,
        ),
      ),
    );
    return { phases, endedAt, drained };
  });

const searchUntilBuilt = (reads: ZoteroReadsClient, query: string) =>
  Effect.gen(function* () {
    const progress: (number | null)[] = [];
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
        return yield* cannotFail(
          "The search fails only while the index builds",
          answer.failure,
        );
      progress.push(answer.failure.total);
      yield* Fiber.join(ready);
    }
  });

function damageRefreshState(path: string): void {
  let page;
  {
    using db = new DatabaseSync(path, { readOnly: true });
    page = db
      .prepare(
        "select (rootpage - 1) * page_size as start, page_size as size from sqlite_schema, pragma_page_size where name = 'itemIndexSource'",
      )
      .get() as { start: number; size: number };
  }
  damageFile(path, page.start, page.start + page.size);
}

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

const HERBS = ["basil", "thyme", "sage"] as const;

const HERB_ITEMS = 12;

const HERB_FILLER = 400;

function herbDatabase(herb: string, prefix: string): string {
  const path = join(mkdtempSync(join(root, "herbs-")), "zotero.sqlite");
  using db = new DatabaseSync(path);
  createFixtureSchema(db);
  db.exec(unitLibrarySeed());
  db.exec(`insert into settings (setting, key, value) values ('account', 'localUserKey', '${prefix}LOCAL1');
    with recursive n(i) as (select 1 union all select i + 1 from n where i < ${HERB_ITEMS})
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
      select 1000 + i, 1, '2001-01-01 00:00:00', '2001-01-01 00:00:00', 1, printf('${prefix}P%03d', i) from n
      union all select 1100 + i, 4, '2001-01-01 00:00:00', '2001-01-01 00:00:00', 1, printf('${prefix}A%03d', i) from n;
    with recursive n(i) as (select 1 union all select i + 1 from n where i < ${HERB_ITEMS})
    insert into itemDataValues (valueID, value) select 50000 + i, '${herb} study ' || i from n;
    insert into itemData (itemID, fieldID, valueID) select valueID - 49000, 10, valueID from itemDataValues where valueID > 50000;
    with recursive n(i) as (select 1 union all select i + 1 from n where i < ${HERB_ITEMS})
    insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position)
      select 1100 + i, 101, 1, '', '${herb} note ' || i, '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}' from n;
    with recursive n(i) as (select 1 union all select i + 1 from n where i < ${HERB_FILLER})
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
      select 1200 + i, 1, '2001-01-01 00:00:00', '2001-01-01 00:00:00', 1, printf('FILL%04d', i) from n;`);
  return path;
}

function renameHerb(path: string, from: string, to: string): void {
  using db = new DatabaseSync(path);
  db.exec(`begin;
    update itemDataValues set value = replace(value, '${from} ', '${to} ') where value like '${from} %';
    update itemAnnotations set comment = replace(comment, '${from} ', '${to} ') where comment like '${from} %';
    update libraries set clientVersion = clientVersion + 1 where libraryID = 1;
    update items set dateModified = '2002-01-01 00:00:00', clientDateModified = '2002-01-01 00:00:00', synced = 0,
      clientVersion = (select clientVersion from libraries where libraryID = 1) where itemID > 1000;
    commit;`);
}

type HerbKeys = Record<string, { papers: string[]; annotations: string[] }>;

function herbsIn(path: string): HerbKeys {
  using db = new DatabaseSync(path, { readOnly: true });
  const keys = (query: string, herb: string) =>
    db
      .prepare(query)
      .all(`${herb} %`)
      .map((row) => String(row.key))
      .toSorted();
  return Object.fromEntries(
    HERBS.map((herb) => [
      herb,
      {
        papers: keys(
          `select i.key from items as i join itemData as d on d.itemID = i.itemID and d.fieldID = 10
            join itemDataValues as v on v.valueID = d.valueID where v.value like ?`,
          herb,
        ),
        annotations: keys(
          "select i.key from items as i join itemAnnotations as a on a.itemID = i.itemID where a.comment like ?",
          herb,
        ),
      },
    ]),
  );
}

const annotationKeys = (reads: ZoteroReadsClient, herb: string) =>
  Effect.map(
    findIn(reads, findRequest(herb, { kinds: ["annotation"] })),
    ({ hits }) => hits.map(({ key }) => key).toSorted(),
  );

const herbHits = (reads: ZoteroReadsClient) =>
  Effect.map(
    Effect.forEach(
      HERBS,
      (herb) =>
        Effect.all(
          {
            papers: Effect.map(keysOf(reads, herb, [1]), (keys) =>
              keys.toSorted(),
            ),
            annotations: annotationKeys(reads, herb),
          },
          { concurrency: 1 },
        ),
      { concurrency: 1 },
    ),
    (found): HerbKeys =>
      Object.fromEntries(HERBS.map((herb, at) => [herb, found[at]!])),
  );

const sliceGate = Effect.gen(function* () {
  const open = yield* SubscriptionRef.make(true);
  const waits = yield* SubscriptionRef.make(0);
  return {
    betweenSlices: Effect.gen(function* () {
      if (yield* SubscriptionRef.get(open)) return;
      yield* SubscriptionRef.update(waits, (count) => count + 1);
      yield* SubscriptionRef.changes(open).pipe(
        Stream.filter((now) => now),
        Stream.runHead,
      );
    }),
    close: SubscriptionRef.set(open, false),
    open: SubscriptionRef.set(open, true),
    held: SubscriptionRef.changes(waits).pipe(
      Stream.filter((count) => count > 0),
      Stream.runHead,
    ),
  };
});

type SliceGate = Effect.Success<typeof sliceGate>;

interface Replacing {
  readonly reads: ZoteroReadsClient;
  readonly path: string;
  readonly gate: SliceGate;
  readonly drained: Effect.Success<ReturnType<typeof drainsOf>>["drained"];
}

const followed = (reads: ZoteroReadsClient, query: string) =>
  Effect.andThen(reads.Refresh(), Effect.result(keysOf(reads, query, [1])));

const renamedOver = (from: string, path: string) => {
  copyFileSync(from, `${path}.new`);
  renameSync(`${path}.new`, path);
};

const copiedOver = (from: string, path: string) => copyFileSync(from, path);

const anotherDatabase = ({ gate }: Replacing) =>
  Effect.gen(function* () {
    const other = herbDatabase("sage", "SG");
    {
      using db = new DatabaseSync(other);
      db.exec("update libraries set clientVersion = clientVersion + 7");
    }
    yield* gate.close;
    return other;
  });

const OWN_CLONES = `${ZOTERO_DB_READ_TEMP_PREFIX}${process.pid}-`;

function openFilesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const real = realpathSync(dir);
  const open =
    process.platform === "linux"
      ? readdirSync("/proc/self/fd").flatMap((fd) => {
          try {
            return [readlinkSync(join("/proc/self/fd", fd))];
          } catch {
            return [];
          }
        })
      : process.platform === "darwin"
        ? execFileSync("lsof", ["-n", "-P", "-p", String(process.pid), "-Fn"], {
            encoding: "utf8",
          })
            .split("\n")
            .filter((line) => line.startsWith("n"))
            .map((line) => line.slice(1))
        : [];
  return open.filter((path) => path.startsWith(`${real}/`));
}

const refusingOpenClones = Effect.gen(function* () {
  const removals = yield* SubscriptionRef.make(0);
  const removed: string[] = [];
  const refused: string[] = [];
  const fileSystem = layerNodeFileSystemWith((fs) => ({
    remove: (target, options) =>
      basename(target).startsWith(OWN_CLONES)
        ? Effect.suspend(() => {
            removed.push(target);
            if (process.platform === "win32")
              return fs
                .remove(target, options)
                .pipe(
                  Effect.tapError(() =>
                    Effect.sync(() => refused.push(target)),
                  ),
                );
            if (openFilesUnder(target).length === 0)
              return fs.remove(target, options);
            refused.push(target);
            return Effect.fail(
              PlatformError.systemError({
                _tag: "Busy",
                module: "FileSystem",
                method: "remove",
                pathOrDescriptor: target,
              }),
            );
          }).pipe(
            Effect.ensuring(
              SubscriptionRef.update(removals, (count) => count + 1),
            ),
          )
        : fs.remove(target, options),
  }));
  const removedAfter = (count: number) =>
    SubscriptionRef.changes(removals).pipe(
      Stream.filter((seen) => seen >= count),
      Stream.take(1),
      Stream.runDrain,
    );
  return { fileSystem, removed, refused, removedAfter };
});

describe.skipIf(LIBRARY === null)(
  `search of the local Zotero database${skip}`,
  () => {
    it.effect(
      "removes the clone of each refresh after a build, a change and a search, also where an open file cannot be removed",
      () =>
        Effect.gen(function* () {
          const databasePath = seededDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const clones = yield* refusingOpenClones;
          const reads = yield* openReads(
            {
              ...localConfig(databasePath, {
                library: LIBRARY!,
                version: 1,
                path,
              }),
              readMode: "copy",
            },
            clones.fileSystem,
          );
          const { endedAt } = yield* drainsOf(reads);

          const error = yield* Effect.flip(
            reads.SearchItems({ libraryIDs: [1], query: "", limit: 50 }),
          );
          expect(error).toMatchObject({ _tag: "SearchIndexBuilding" });
          yield* endedAt(1);
          yield* reads.Refresh();
          yield* clones.removedAfter(1);
          yield* reads.Refresh();
          yield* clones.removedAfter(2);
          const keys = yield* keysOf(reads, "kahneman", [1]);
          expect(keys).toContain("GAZZZZZY");
          yield* reads.Refresh();
          yield* clones.removedAfter(3);

          expect(clones.refused).toEqual([]);
          expect(clones.removed).toHaveLength(3);
          expect(clones.removed.filter((dir) => existsSync(dir))).toEqual([]);
        }).pipe(Effect.scoped),
    );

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
          const keys = yield* keysOf(reads, "lecture slides", [1]);
          expect(keys).toEqual([]);
          const deletedKeys = yield* keysOf(reads, "deleted", [1]);
          expect(deletedKeys).toEqual([]);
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
          const keys = yield* keysOf(reads, "yangtze", [1]);
          expect(keys).toEqual([]);
          const groupYangtze = yield* keysOf(reads, "yangtze", [2]);
          expect(groupYangtze).toEqual(["GROUP001"]);
          const allYangtze = yield* keysOf(reads, "yangtze", [1, 2]);
          expect(allYangtze).toEqual(["GROUP001"]);
          const groupKahneman = yield* keysOf(reads, "kahneman", [2]);
          expect(groupKahneman).toEqual([]);
          expect(
            (yield* keysOf(reads, "kahneman", [1, 2])).slice(0, 1),
          ).toEqual(["GAZZZZZ2"]);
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
            "GAZZZZZ2",
            "GAZZZZZY",
            "GAZZZZZ3",
          ]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "tells the change feed that the index builds, with its progress, that it answers while it builds the units, and when it is ready",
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
            Stream.takeUntil(
              (event) => event.state._tag === "Ready" && !event.state.updating,
            ),
            Stream.runCollect,
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* Deferred.await(subscribed);
          yield* searchUntilBuilt(reads, "kahneman");
          const seen = (yield* Fiber.join(events)).map((event) => event.state);
          expect(seen[0]).toEqual({
            _tag: "Building",
            done: 0,
            total: MATCH_RULE_PAPERS.length,
          });
          expect(seen.slice(-2)).toEqual([
            { _tag: "Ready", updating: true },
            { _tag: "Ready", updating: false },
          ]);
          expect(
            seen.slice(1, -2).every((step) => step._tag === "Building"),
          ).toBe(true);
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
        "another Zotero database copied over the file while ZotLit is closed",
        (path: string, databasePath: string) => {
          const other = seededDatabase();
          {
            using db = new DatabaseSync(other);
            db.exec(
              "insert into settings (setting, key, value) values ('account', 'localUserKey', 'OTHERDB1')",
            );
          }
          copyFileSync(other, databasePath);
          return {
            config: localConfig(databasePath, {
              library: LIBRARY!,
              version: 1,
              path,
            }),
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
        expect(again.keys[0]).toBe("GAZZZZZ2");
      }),
    );

    it.effect.each([
      [
        "a backup older than the change the index followed",
        "a rename",
        renamedOver,
        ({ reads, path, gate, drained }: Replacing) =>
          Effect.gen(function* () {
            copyFileSync(path, `${path}.bak`);
            renameHerb(path, "basil", "thyme");
            yield* followed(reads, "thyme");
            yield* drained;
            yield* gate.close;
            return `${path}.bak`;
          }),
      ],
      [
        "another Zotero database with newer change marks",
        "a copy in place",
        copiedOver,
        anotherDatabase,
      ],
    ] as const)(
      "builds the index again when %s replaces the Zotero database file by %s, and answers from the new file",
      ([, , put, before]) =>
        Effect.gen(function* () {
          const path = herbDatabase("basil", "BA");
          const gate = yield* sliceGate;
          const reads = yield* openReads(
            localConfig(path, {
              library: LIBRARY!,
              version: 1,
              path: join(path, "..", "search.sqlite"),
            }),
            NodeFileSystem.layer,
            { betweenSlices: gate.betweenSlices },
          );
          const { drained } = yield* drainsOf(reads);
          yield* searchUntilBuilt(reads, "basil");
          yield* drained;
          const replacement = yield* before({ reads, path, gate, drained });

          put(replacement, path);
          yield* followed(reads, "basil");
          const replaced = yield* reads.SearchIndexStatus();
          const truth = herbsIn(path);
          const building = yield* Effect.forEach(
            HERBS,
            (herb) =>
              Effect.map(annotationKeys(reads, herb), (keys) =>
                keys.filter((key) => !truth[herb]!.annotations.includes(key)),
              ),
            { concurrency: 1 },
          );
          yield* gate.open;
          yield* drained;

          expect({
            replaced: replaced._tag,
            building: building.flat(),
            ready: yield* herbHits(reads),
          }).toEqual({ replaced: "Building", building: [], ready: truth });
        }).pipe(Effect.scoped),
    );

    it.effect.each([
      {
        name: "from its first byte",
        damage: (path: string) => damageFile(path),
      },
      {
        name: "after its first page",
        damage: (path: string) => damageFile(path, 4096),
      },
      {
        name: "only in the state of the last refresh",
        damage: damageRefreshState,
      },
    ])(
      "replaces an index file that is damaged $name, says so, and answers from the new file",
      ({ damage }) =>
        Effect.gen(function* () {
          const databasePath = seededDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const config = localConfig(databasePath, {
            library: LIBRARY!,
            version: 1,
            path,
          });
          const before = yield* Effect.scoped(
            Effect.flatMap(openReads(config), (reads) =>
              searchUntilBuilt(reads, "kahneman"),
            ),
          );
          damage(path);

          const reads = yield* openReads(config);
          const replaced = yield* reads.Changes().pipe(
            Stream.filter((event) => event._tag === "search-file-replaced"),
            Stream.runHead,
            Effect.forkChild({ startImmediately: true }),
          );
          const after = yield* searchUntilBuilt(reads, "kahneman");
          expect(after.keys).toEqual(before.keys);
          const event = yield* Fiber.join(replaced);
          expect(event).toEqual(
            Option.some({ _tag: "search-file-replaced", file: "index" }),
          );
        }).pipe(Effect.scoped),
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
      "tries the local index again at the next refresh after an update fails, and logs the failure under the category of the local index",
      () =>
        Effect.gen(function* () {
          using logs = captureLogRecords();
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
          expect(
            logs.records.filter(({ text }) =>
              text.startsWith("The index of the local Zotero database"),
            ),
          ).toMatchObject([
            {
              text: "The index of the local Zotero database could not be updated",
              category: ["zotlit", "obsidian", "zotero-reads", "local-search"],
            },
          ]);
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
          const error = yield* Effect.flip(
            reads.SearchItems({
              libraryIDs: [1],
              query: "kahneman",
              limit: 10,
            }),
          );
          expect(error).toMatchObject({ _tag: "SearchIndexIncomplete" });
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
            message: stringContaining("missing-library"),
          });
          const searchIndexStatus = yield* reads.SearchIndexStatus();
          expect(searchIndexStatus).toMatchObject({
            _tag: "Incomplete",
            problem: stringContaining("missing-library"),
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
            _tag: "SearchComponentMissing",
            component: "search-tokenizer",
          });
          const searchIndexStatus = yield* reads.SearchIndexStatus();
          expect(searchIndexStatus).toEqual({
            _tag: "ComponentMissing",
            component: "search-tokenizer",
          });
        }).pipe(Effect.scoped),
    );
  },
);

type Form = "highest" | "lowest";

const SAVED = "2026-11-28 10:00:00";

const FUTURE = "2999-01-01 00:00:00";

const READ = "2026-11-28 11:00:00";

const EDITED = "2026-11-28 12:00:00";

const RESTORED = "2026-11-28 13:00:00";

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
  stamp(zotero, itemIDs, { when, modified: true });
}

function stamp(
  zotero: Zotero,
  itemIDs: readonly number[],
  { when, modified }: { readonly when: string; readonly modified: boolean },
) {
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
        `update items set dateModified = ${modified ? "?" : "dateModified"}, clientDateModified = ?, synced = 0${
          zotero.counters
            ? ", clientVersion = (select clientVersion from libraries where libraryID = items.libraryID)"
            : ""
        } where itemID = ?`,
      )
      .run(...(modified ? [when] : []), when, itemID);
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

function trash(zotero: Zotero, itemID: number, when = SAVED) {
  zotero.db
    .prepare(
      "update items set synced = 0, clientDateModified = ?, dateModified = ? where itemID = ?",
    )
    .run(when, when, itemID);
  zotero.db
    .prepare("insert or ignore into deletedItems (itemID) values (?)")
    .run(itemID);
}

function restore(zotero: Zotero, itemID: number, when = SAVED) {
  zotero.db.prepare("delete from deletedItems where itemID = ?").run(itemID);
  save(zotero, [itemID], when);
}

interface ChildOptions {
  readonly itemID?: number | null;
  readonly when?: string;
}

function addChild(
  zotero: Zotero,
  typeName: "note" | "attachment" | "annotation",
  { itemID = null, when = SAVED }: ChildOptions = {},
): number {
  keys += 1;
  const { lastInsertRowid } = zotero.db
    .prepare(
      `insert into items (itemID, itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key)
        values (?, (select itemTypeID from itemTypesCombined where typeName = ?), ?, ?, ?, 1, ?)`,
    )
    .run(
      itemID,
      typeName,
      when,
      when,
      when,
      `CHILD${keys.toString(32).toUpperCase().padStart(3, "0")}`,
    );
  return Number(lastInsertRowid);
}

function addNote(
  zotero: Zotero,
  parentItemID: number,
  { itemID = null, when = SAVED }: ChildOptions = {},
): number {
  const noteID = addChild(zotero, "note", { itemID, when });
  zotero.db
    .prepare(
      "insert into itemNotes (itemID, parentItemID, note, title) values (?, ?, '<p>Reading note</p>', 'Reading note')",
    )
    .run(noteID, parentItemID);
  save(zotero, [noteID], when);
  return noteID;
}

function addAttachment(zotero: Zotero, parentItemID: number): number {
  const attachmentID = addChild(zotero, "attachment");
  zotero.db
    .prepare(
      "insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path) values (?, ?, 0, 'application/pdf', 'storage:paper.pdf')",
    )
    .run(attachmentID, parentItemID);
  save(zotero, [attachmentID]);
  return attachmentID;
}

function addAnnotation(zotero: Zotero, attachmentID: number): number {
  const annotationID = addChild(zotero, "annotation");
  zotero.db
    .prepare(
      "insert into itemAnnotations (itemID, parentItemID, type, text, sortIndex, position, isExternal) values (?, ?, 1, 'Marked passage', '00000|000000|00000', '{\"pageIndex\":0,\"rects\":[[0,0,1,1]]}', 0)",
    )
    .run(annotationID, attachmentID);
  save(zotero, [annotationID]);
  return annotationID;
}

const sqlSeconds = (when: string) =>
  DateTime.toEpochMillis(DateTime.makeUnsafe(`${when.replace(" ", "T")}Z`)) /
  1000;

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

function readerActivity(zotero: Zotero): Map<string, number> {
  const db = connectClient(zotero.db);
  return new Map(
    computeLastActivity(db, readLibraryItemIDs(db, 1)).map((item) => [
      item.key,
      item.lastActivity ?? 0,
    ]),
  );
}

const FTS_STATE = `select (select group_concat(id || ':' || hex(block)) from itemIndex_data) as data,
  (select group_concat(id || ':' || c0 || c1 || c2 || c3 || c4) from itemIndex_content) as content`;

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
  reader.exec("insert into itemIndex (itemIndex) values ('integrity-check')");
  reader.exec("insert into unitIndex (unitIndex) values ('integrity-check')");
  const rows = (text: string) => reader.prepare(text).all();
  return {
    records: indexRecords(reader),
    units: unitRows(reader),
    itemEnds: endsRows(rows, "item"),
    unpaired: [...unpairedRows(rows, "item"), ...unpairedRows(rows, "unit")],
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

const child = { itemID: 0 };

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
  "a child note added": {
    steps: [
      (zotero) => {
        addNote(zotero, articles(zotero, 1)[0]!);
      },
    ],
    writes: [["activity"]],
  },
  "an attachment read": {
    steps: [
      (zotero) => {
        child.itemID = addAttachment(zotero, articles(zotero, 1)[0]!);
      },
      (zotero) => {
        zotero.db
          .prepare("update itemAttachments set lastRead = ? where itemID = ?")
          .run(sqlSeconds(READ), child.itemID);
        stamp(zotero, [child.itemID], { when: READ, modified: false });
      },
    ],
  },
  "a child note edited": {
    steps: [
      (zotero) => {
        child.itemID = addNote(zotero, articles(zotero, 1)[0]!);
      },
      (zotero) => {
        zotero.db
          .prepare(
            "update itemNotes set note = '<p>Edited reading note</p>' where itemID = ?",
          )
          .run(child.itemID);
        save(zotero, [child.itemID], EDITED);
      },
    ],
  },
  "an annotation edited": {
    steps: [
      (zotero) => {
        child.itemID = addAnnotation(
          zotero,
          addAttachment(zotero, articles(zotero, 1)[0]!),
        );
      },
      (zotero) => {
        zotero.db
          .prepare(
            "update itemAnnotations set comment = 'Edited comment' where itemID = ?",
          )
          .run(child.itemID);
        save(zotero, [child.itemID], EDITED);
      },
    ],
  },
  "an annotation trashed and restored": {
    steps: [
      (zotero) => {
        child.itemID = addAnnotation(
          zotero,
          addAttachment(zotero, articles(zotero, 1)[0]!),
        );
      },
      (zotero) => trash(zotero, child.itemID, EDITED),
      (zotero) => restore(zotero, child.itemID, RESTORED),
    ],
  },
  "an annotated attachment moved to another paper": {
    steps: [
      (zotero) => {
        child.itemID = addAttachment(zotero, articles(zotero, 1)[0]!);
        addAnnotation(zotero, child.itemID);
      },
      (zotero) => {
        zotero.db
          .prepare(
            "update itemAttachments set parentItemID = ? where itemID = ?",
          )
          .run(articles(zotero, 1)[1]!, child.itemID);
        save(zotero, [child.itemID], EDITED);
      },
    ],
  },
  "an abstract added and edited": {
    steps: [
      (zotero) => {
        const [itemID] = articles(zotero, 1);
        setField(zotero, itemID!, ["abstractNote", "Fieldwork in 河川 towns"]);
        save(zotero, [itemID!]);
      },
      (zotero) => {
        const [itemID] = articles(zotero, 1);
        setField(zotero, itemID!, [
          "abstractNote",
          "Harbour ledgers revisited",
        ]);
        save(zotero, [itemID!], EDITED);
      },
    ],
  },
  "a child note trashed and restored": {
    steps: [
      (zotero) => {
        child.itemID = addNote(zotero, articles(zotero, 1)[0]!, { when: READ });
      },
      (zotero) => trash(zotero, child.itemID, EDITED),
      (zotero) => restore(zotero, child.itemID, RESTORED),
    ],
  },
  "an attachment with a read time trashed": {
    steps: [
      (zotero) => {
        child.itemID = addAttachment(zotero, articles(zotero, 1)[0]!);
        zotero.db
          .prepare("update itemAttachments set lastRead = ? where itemID = ?")
          .run(sqlSeconds(READ), child.itemID);
        stamp(zotero, [child.itemID], { when: READ, modified: false });
      },
      (zotero) => trash(zotero, child.itemID, EDITED),
    ],
  },
  "an annotation trashed": {
    steps: [
      (zotero) => {
        child.itemID = addAnnotation(
          zotero,
          addAttachment(zotero, articles(zotero, 1)[0]!),
        );
        save(zotero, [child.itemID], EDITED);
      },
      (zotero) => trash(zotero, child.itemID, RESTORED),
    ],
  },
  "a child note deleted with no trash step": {
    steps: [
      (zotero) => {
        child.itemID = addNote(zotero, articles(zotero, 1)[0]!, { when: READ });
        save(zotero, [articles(zotero, 1)[1]!], EDITED);
      },
      (zotero) => erase(zotero, child.itemID),
    ],
  },
  "the newest annotation of a paper erased in the PDF reader": {
    steps: [
      (zotero) => {
        const [paper, other, edited] = articles(zotero, 1);
        const attachmentID = addAttachment(zotero, paper!);
        addAnnotation(zotero, attachmentID);
        child.itemID = addAnnotation(zotero, attachmentID);
        save(zotero, [child.itemID], EDITED);
        addNote(zotero, other!, { when: READ });
        save(zotero, [edited!], RESTORED);
      },
      (zotero) => erase(zotero, child.itemID),
    ],
  },
  "the newest annotation erased in the PDF reader with no later save": {
    steps: [
      (zotero) => {
        const attachmentID = addAttachment(zotero, articles(zotero, 1)[0]!);
        child.itemID = addAnnotation(zotero, attachmentID);
        save(zotero, [child.itemID], EDITED);
      },
      (zotero) => erase(zotero, child.itemID),
    ],
    writes: [["activity"]],
  },
  "the paper of a child note moved to the trash and restored": {
    steps: [
      (zotero) => {
        trashed.itemID = articles(zotero, 1)[0]!;
        addNote(zotero, trashed.itemID, { when: READ });
      },
      (zotero) => trash(zotero, trashed.itemID, EDITED),
      (zotero) => restore(zotero, trashed.itemID, RESTORED),
    ],
  },
  "a child note moved to another paper": {
    steps: [
      (zotero) => {
        child.itemID = addNote(zotero, articles(zotero, 1)[0]!, {
          when: EDITED,
        });
      },
      (zotero) => {
        zotero.db
          .prepare("update itemNotes set parentItemID = ? where itemID = ?")
          .run(articles(zotero, 1)[1]!, child.itemID);
        save(zotero, [child.itemID], EDITED);
      },
    ],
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
        addNote(zotero, articles(zotero, 1)[0]!, {
          itemID: afterRestart(zotero),
        });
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
          addNote(zotero, book, { itemID: afterRestart(zotero) });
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

const SAVE_ONLY_CHANGES: ReadonlySet<string> = new Set([
  "a new item",
  "an import of 300 items, which the first search waits for",
  "a child note added",
  "a child note edited",
  "an annotation edited",
  "an annotated attachment moved to another paper",
  "an abstract added and edited",
  "a child note moved to another paper",
  "a tag and a collection added",
]);

const changeCases = FORMS.flatMap(([version, form]) =>
  Object.entries(CHANGES)
    .filter(([name]) => form === "highest" || !SAVE_ONLY_CHANGES.has(name))
    .map(([name, change]) => [`${version}: ${name}`, form, change] as const),
);

const UNIT_FILLER = 4 * UNIT_RANGE;

function unitDatabase(): string {
  const path = join(mkdtempSync(join(root, "units-")), "zotero.sqlite");
  using db = new DatabaseSync(path);
  createFixtureSchema(db);
  db.exec(unitLibrarySeed());
  db.exec(`with recursive n(i) as (select 1 union all select i + 1 from n where i < ${UNIT_FILLER})
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
    select 1000 + i, 1, '2001-01-01 00:00:00', '2001-01-01 00:00:00', 1, printf('FILL%04d', i) from n`);
  return path;
}

const unitsOf = (reads: ZoteroReadsClient, search: string) =>
  Effect.map(findIn(reads, findRequest(search)), ({ hits, indexes }) => ({
    keys: hits.map(({ key }) => key),
    state: indexes[0]!.state,
  }));

describe.skipIf(LIBRARY === null)(
  `the unit search of the local Zotero database${skip}`,
  () => {
    it.effect.each([
      [
        "no unit tables",
        "drop table unitIndex; drop table unitIndexUnits; drop table unitIndexMeta",
      ],
      [
        "the unit index of an earlier build",
        `drop table unitIndex;
        create virtual table unitIndex using fts5(text, comment, abstract, note,
          tokenize = 'zotlit', content = '', contentless_delete = 1, prefix = '5')`,
      ],
      ["no ends table of the units", "drop table unitEnds"],
    ] as const)(
      "builds the units of an index with %s, and answers that they build and then the hits",
      ([, change]) =>
        Effect.gen(function* () {
          const databasePath = unitDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const config = localConfig(databasePath, {
            library: LIBRARY!,
            version: 1,
            path,
          });
          yield* Effect.scoped(
            Effect.flatMap(openReads(config), (reads) => findsBuilt(reads)),
          );
          {
            using index = new DatabaseSync(path, { allowExtension: true });
            loadSearchTokenizer(index, LIBRARY!);
            index.exec(change);
          }
          const reads = yield* openReads(config);
          const building = yield* unitsOf(reads, "quillon");
          yield* findsBuilt(reads);
          const ready = yield* unitsOf(reads, "quillon");
          const total = UNIT_LIBRARY_ITEMS + UNIT_FILLER;
          expect(building.state).toMatchObject({ _tag: "Building", total });
          expect(
            building.state._tag === "Building" ? building.state.done : total,
          ).toBeLessThan(total);
          expect(ready).toEqual({
            keys: ["QCMNT222", "QTEXT222", "GAZZZZZ2"],
            state: { _tag: "Ready", updating: false },
          });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "goes on with a unit build that a close cut at the first request after the next open, from the item where it stopped, and counts the items it wrote",
      () =>
        Effect.gen(function* () {
          const databasePath = unitDatabase();
          const path = join(databasePath, "..", "search.sqlite");
          const config = localConfig(databasePath, {
            library: LIBRARY!,
            version: 1,
            path,
          });
          const unitBuildStarted = () => {
            using index = new DatabaseSync(path, { readOnly: true });
            const cursor = index
              .prepare("select value from unitIndexMeta where key = 'cursor'")
              .get();
            return Number(cursor?.["value"] ?? 0) > 0;
          };
          const progressAfter = (unitSteps: number) =>
            Effect.scoped(
              Effect.gen(function* () {
                const stopped = yield* Deferred.make<void>();
                let steps = 0;
                const reads = yield* openReads(config, NodeFileSystem.layer, {
                  betweenSlices: Effect.suspend(() =>
                    unitBuildStarted() && ++steps === unitSteps
                      ? Effect.andThen(
                          Deferred.succeed(stopped, undefined),
                          Effect.never,
                        )
                      : Effect.void,
                  ),
                });
                yield* Effect.exit(
                  reads.SearchItems({ libraryIDs: [1], query: "", limit: 1 }),
                );
                yield* Deferred.await(stopped);
                return (yield* unitsOf(reads, "quillon")).state;
              }),
            );
          const progress = [yield* progressAfter(2), yield* progressAfter(1)];
          const reads = yield* openReads(config);
          yield* findsBuilt(reads);
          using index = new DatabaseSync(path, { allowExtension: true });
          loadSearchTokenizer(index, LIBRARY!);
          const total = UNIT_LIBRARY_ITEMS + UNIT_FILLER;
          expect(progress).toEqual([
            { _tag: "Building", done: 2 * UNIT_RANGE, total },
            { _tag: "Building", done: 3 * UNIT_RANGE, total },
          ]);
          expect(unitRows(index)).toEqual(storedIndex(databasePath).units);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "finds a child note by a word of its text after each change in Zotero, with its live paper, and not while the note or its paper is in the trash, nor after Zotero deletes it",
      () =>
        Effect.gen(function* () {
          const scenario = yield* Effect.acquireDisposable(
            Effect.sync(() =>
              openScenarioDatabase((sqlite) => sqlite, {
                storage: "temp-directory",
                layout: "highest",
              }),
            ),
          );
          const zotero: Zotero = {
            db: scenario.sqlite,
            path: scenario.path,
            counters: true,
          };
          const reads = yield* openReads(
            localConfig(scenario.path, {
              library: LIBRARY!,
              version: 1,
              path: join(scenario.path, "..", "search.sqlite"),
            }),
          );
          yield* findsBuilt(reads);
          const [paper, other] = articles(zotero, 1);
          const noteID = addNote(zotero, paper!);
          const change = (
            statement: string,
            ...values: (string | number)[]
          ) => {
            zotero.db.prepare(statement).run(...values, noteID);
            save(zotero, [noteID], EDITED);
          };
          const keyOf = (itemID: number) =>
            one<{ key: string }>(
              zotero.db,
              "select key from items where itemID = ?",
              itemID,
            ).key;
          const found = (word: string) =>
            Effect.gen(function* () {
              yield* reads.Refresh();
              const { hits } = yield* findIn(
                reads,
                findRequest(word, { kinds: ["note"] }),
              );
              return hits.map(({ key, parentItemID }) => [
                key,
                keyOf(parentItemID),
              ]);
            });
          const [note, first, second] = [noteID, paper!, other!].map(keyOf);
          const setNote = "update itemNotes set note = ? where itemID = ?";
          change(
            setNote,
            '<div class="zotero-note znv1"><p>Quayside <b>tallies</b></p></div>',
          );
          const added = yield* found("tallies");
          change(
            setNote,
            '<div class="zotero-note znv1"><p>Quayside ledgers</p></div>',
          );
          const edited = [yield* found("tallies"), yield* found("ledgers")];
          change(
            "update itemNotes set parentItemID = ? where itemID = ?",
            other!,
          );
          const moved = yield* found("ledgers");
          trash(zotero, other!, EDITED);
          const paperTrashed = yield* found("ledgers");
          restore(zotero, other!, RESTORED);
          const paperRestored = yield* found("ledgers");
          trash(zotero, noteID, EDITED);
          const trashedNote = yield* found("ledgers");
          restore(zotero, noteID, RESTORED);
          const restoredNote = yield* found("ledgers");
          erase(zotero, noteID);
          const deleted = yield* found("ledgers");
          expect({
            added,
            edited,
            moved,
            paperTrashed,
            paperRestored,
            trashedNote,
            restoredNote,
            deleted,
          }).toEqual({
            added: [[note, first]],
            edited: [[], [[note, first]]],
            moved: [[note, second]],
            paperTrashed: [],
            paperRestored: [[note, second]],
            trashedNote: [],
            restoredNote: [[note, second]],
            deleted: [],
          });
        }).pipe(Effect.scoped),
    );
  },
);

describe.skipIf(LIBRARY === null)(`a change in Zotero${skip}`, () => {
  it.effect.each(changeCases)(
    "gives the index of a fresh build for %s",
    ([, form, change]) =>
      Effect.gen(function* () {
        const scenario = yield* Effect.acquireDisposable(
          Effect.sync(() =>
            openScenarioDatabase((sqlite) => sqlite, {
              storage: "temp-directory",
              layout: form,
            }),
          ),
        );
        scenario.sqlite.exec("pragma foreign_keys = on");
        const zotero: Zotero = {
          db: scenario.sqlite,
          path: scenario.path,
          counters: form === "highest",
        };
        const path = join(scenario.path, "..", "search.sqlite");
        const reads = yield* openReads(
          localConfig(scenario.path, { library: LIBRARY!, version: 1, path }),
        );
        const { drained } = yield* drainsOf(reads);
        yield* searchUntilBuilt(reads, "");
        yield* drained;
        using reader = indexReader(path);
        const building = yield* SubscriptionRef.make<{ _tag: string }[]>([]);
        yield* reads.Changes().pipe(
          Stream.filter((event) => event._tag === "search-index"),
          Stream.runForEach((event) =>
            SubscriptionRef.update(building, (seen) => [...seen, event.state]),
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
            yield* SubscriptionRef.update(building, (seen) => [
              ...seen,
              answer.failure,
            ]);
          const found =
            answer._tag === "Success" &&
            answer.success.some((hit) => hit.item.key === probe?.key);
          expect([probe?.query, found]).toEqual([
            probe?.query,
            probe?.found ?? false,
          ]);
          if (probe === undefined && !waits && answer._tag === "Success") {
            const activity = readerActivity(zotero);
            expect(
              answer.success.map((hit) => activity.get(hit.item.key)),
            ).toEqual(
              [...activity.values()].toSorted((a, b) => b - a).slice(0, 50),
            );
          }
          if (waits) yield* drained;
          else {
            const searchIndexStatus = yield* reads.SearchIndexStatus();
            expect(draining(searchIndexStatus)).toBe(false);
          }
          const after = indexState(reader);
          const stored = storedIndex(scenario.path);
          expect(after.records).toEqual(stored.records);
          expect(after.units).toEqual(stored.units);
          expect(after.itemEnds).toEqual(stored.itemEnds);
          expect(after.unpaired).toEqual([]);
          expect(
            change.writes === undefined || [
              isDeepStrictEqual(after.fts, before.fts),
              changedFields(before.records, after.records),
            ],
          ).toEqual(change.writes === undefined || [true, change.writes]);
        }
        const delivered = (holds: (seen: { _tag: string }[]) => boolean) =>
          SubscriptionRef.changes(building).pipe(
            Stream.filter((seen) => holds(seen)),
            Stream.take(1),
            Stream.runDrain,
          );
        if (change.comparesOn?.includes(form)) {
          yield* delivered((seen) => seen.some((step) => built(step)));
          return;
        }
        yield* reads.Configure(
          localConfig(scenario.path, {
            library: LIBRARY!,
            version: 1,
            path: join(scenario.path, "..", "sentinel.sqlite"),
          }),
        );
        const sentinel = yield* searchUntilBuilt(reads, "");
        const start = {
          _tag: "Building",
          done: 0,
          total: sentinel.progress[0],
        };
        const isStart = (step: unknown) => isDeepStrictEqual(step, start);
        yield* delivered(
          (seen) =>
            seen.some(isStart) &&
            isDeepStrictEqual(seen.at(-1), { _tag: "Ready", updating: false }),
        );
        const seen = SubscriptionRef.getUnsafe(building).filter((step) =>
          built(step),
        );
        expect(seen.slice(0, seen.findIndex(isStart))).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "marks the start and the end of each background build and update of the index, and none for a small change",
    () =>
      Effect.gen(function* () {
        const scenario = yield* Effect.acquireDisposable(
          Effect.sync(() =>
            openScenarioDatabase((sqlite) => sqlite, {
              storage: "temp-directory",
            }),
          ),
        );
        const zotero: Zotero = {
          db: scenario.sqlite,
          path: scenario.path,
          counters: true,
        };
        const path = join(scenario.path, "..", "search.sqlite");
        const reads = yield* openReads(
          localConfig(scenario.path, { library: LIBRARY!, version: 1, path }),
        );
        const { phases, endedAt, drained } = yield* drainsOf(reads);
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
        yield* endedAt(1);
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
        yield* endedAt(2);
        expect(phases.slice(2)).toEqual(["started", "ended"]);

        importItems(700, "Second import");
        yield* reads.Refresh();
        yield* search("Second");
        importItems(700, "Third import");
        yield* reads.Refresh();
        yield* search("Third");
        yield* endedAt(3);
        yield* drained;
        const later = phases.slice(4);
        expect(later.filter((phase) => phase === "started").length).toBe(
          later.filter((phase) => phase === "ended").length,
        );
        const searchIndexStatus = yield* reads.SearchIndexStatus();
        expect(searchIndexStatus).toEqual({
          _tag: "Ready",
          updating: false,
        });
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
        return {
          db,
          next: followLocalSearchIndex(db, {
            tokenizerVersion: 1,
            directory: "zotero",
            file: "zotero",
            layout: layoutOf(scenario.path),
          }),
        };
      };
      const batch = (db: ZoteroWriteDatabase, next: LocalSearchFollow) =>
        writeLocalSearchStep(db, next, 320);
      const drain = (db: ZoteroWriteDatabase, next: LocalSearchFollow) => {
        while (batch(db, next) > 0);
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
      expect(keyIndexes(index)).toEqual(imported > 0 ? KEY_INDEXES : []);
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
      expect(keyIndexes(index)).toEqual(KEY_INDEXES);
    },
  );

  it.each(FORMS)(
    "removes from a %s index the record of an item that an update wrote before it stopped between two batches, when Zotero then deletes the item",
    (_, form) => {
      using scenario = openScenarioDatabase((sqlite) => sqlite, {
        storage: "temp-directory",
        layout: form,
      });
      const zotero: Zotero = {
        db: scenario.sqlite,
        path: scenario.path,
        counters: form === "highest",
      };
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
        return {
          db,
          next: followLocalSearchIndex(db, {
            tokenizerVersion: 1,
            directory: "zotero",
            file: "zotero",
            layout: layoutOf(scenario.path),
          }),
        };
      };
      const drain = ({ db, next }: ReturnType<typeof follow>) => {
        while (writeLocalSearchStep(db, next, 320) > 0);
        index.exec("detach database zotero");
      };
      drain(follow());
      zotero.db.exec("begin");
      const imported = Array.from({ length: 330 }, (_, i) =>
        addItem(zotero, 1, `Imported field study ${i}`),
      );
      zotero.db.exec("commit");
      const stopped = follow();
      expect(stopped.next._tag).toBe("update");
      expect(writeLocalSearchStep(stopped.db, stopped.next, 320)).toBe(320);
      index.exec("detach database zotero");
      expect(indexRecords(index).map((record) => record.itemID)).toContain(
        imported[0],
      );
      erase(zotero, imported[0]!);

      drain(follow());

      const items = new Set(
        zotero.db
          .prepare("select itemID from items")
          .all()
          .map((row) => Number(row.itemID)),
      );
      expect(
        indexRecords(index).filter((record) => !items.has(record.itemID)),
      ).toEqual([]);
      expect(indexState(index).records).toEqual(storedRecords(scenario.path));
    },
  );

  it.each(
    FORMS.flatMap(([version, form]) =>
      (
        ["erased", "moved to another paper", "detached from its paper"] as const
      ).map((change) => [version, change, form] as const),
    ),
  )(
    "gives a %s index the activity of a fresh build when a child that an update wrote before it stopped between two batches is %s",
    (_, change, form) => {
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
        return {
          db,
          next: followLocalSearchIndex(db, {
            tokenizerVersion: 1,
            directory: "zotero",
            file: "zotero",
            layout: layoutOf(scenario.path),
          }),
        };
      };
      const drain = ({ db, next }: ReturnType<typeof follow>) => {
        while (writeLocalSearchStep(db, next, 320) > 0);
        index.exec("detach database zotero");
      };
      const [paper, other] = articles(zotero, 1);
      const attachmentID = addAttachment(zotero, paper!);
      stamp(zotero, [attachmentID], {
        when: "2020-01-01 00:00:00",
        modified: true,
      });
      drain(follow());
      const before = one<{ activity: number }>(
        index,
        "select activity from itemIndexItems where itemID = ?",
        paper!,
      ).activity;
      zotero.db.exec("begin");
      for (let i = 0; i < 330; i++)
        addItem(zotero, 1, `Imported field study ${i}`);
      const childID =
        change === "erased"
          ? addAnnotation(zotero, attachmentID)
          : addNote(zotero, paper!, { when: EDITED });
      zotero.db.exec("commit");
      const stopped = follow();
      expect(stopped.next._tag).toBe("update");
      expect(writeLocalSearchStep(stopped.db, stopped.next, 320)).toBe(320);
      index.exec("detach database zotero");
      expect(
        one<{ activity: number }>(
          index,
          "select activity from itemIndexItems where itemID = ?",
          paper!,
        ).activity,
      ).toBeGreaterThan(before);
      if (change === "erased") erase(zotero, childID);
      else {
        zotero.db
          .prepare("update itemNotes set parentItemID = ? where itemID = ?")
          .run(change === "detached from its paper" ? null : other!, childID);
        save(zotero, [childID], RESTORED);
      }

      drain(follow());

      expect(indexState(index).records).toEqual(storedRecords(scenario.path));
    },
  );

  it("creates one key index in each step after the last record, and goes on with the missing ones after a stop between two of them", () => {
    const path = seededDatabase();
    using index = new DatabaseSync(join(path, "..", "search.sqlite"), {
      allowExtension: true,
    });
    loadSearchTokenizer(index, LIBRARY!);
    const db = connectClient(index);
    const follow = () => {
      index.prepare("attach database ? as zotero").run(`file:${path}?mode=ro`);
      return followLocalSearchIndex(db, {
        tokenizerVersion: 1,
        directory: "zotero",
        file: "zotero",
        layout: layoutOf(path),
      });
    };
    const first = follow();
    const counts: number[] = [];
    while (counts.at(-1) !== 2) {
      expect(writeLocalSearchStep(db, first, 320)).toBeGreaterThan(0);
      counts.push(keyIndexes(index).length);
    }
    expect(counts.filter((count) => count > 0)).toEqual([1, 2]);
    index.exec("detach database zotero");

    const resumed = follow();
    expect(resumed).toMatchObject({ _tag: "build", pending: 0 });
    while (writeLocalSearchStep(db, resumed, 320) > 0);
    expect(keyIndexes(index)).toEqual(KEY_INDEXES);
    expect(indexState(index).records).toEqual(storedRecords(path));
    index.exec("detach database zotero");
    expect(follow()).toMatchObject({ _tag: "update", changes: 0 });
  });

  it("fails a write to an index with no ends table", () => {
    const path = seededDatabase();
    using index = new DatabaseSync(join(path, "..", "search.sqlite"), {
      allowExtension: true,
    });
    loadSearchTokenizer(index, LIBRARY!);
    const db = connectClient(index);
    index.prepare("attach database ? as zotero").run(`file:${path}?mode=ro`);
    const next = followLocalSearchIndex(db, {
      tokenizerVersion: 1,
      directory: "zotero",
      file: "zotero",
      layout: layoutOf(path),
    });
    index.exec("drop table itemEnds");
    expect(() => writeLocalSearchStep(db, next, 320)).toThrow(
      'Failed query: delete from "itemEnds"',
    );
  });

  it("creates the key indexes for the first build of an empty Zotero database that stops before its first step", () => {
    using scenario = openScenarioDatabase((sqlite) => sqlite, {
      storage: "temp-directory",
    });
    scenario.sqlite.exec("pragma foreign_keys = on");
    scenario.sqlite.exec("delete from items");
    const zotero: Zotero = {
      db: scenario.sqlite,
      path: scenario.path,
      counters: true,
    };
    using index = new DatabaseSync(join(scenario.path, "..", "search.sqlite"), {
      allowExtension: true,
    });
    loadSearchTokenizer(index, LIBRARY!);
    const follow = () => {
      index
        .prepare("attach database ? as zotero")
        .run(`file:${scenario.path}?mode=ro`);
      const db = connectClient(index);
      return {
        db,
        next: followLocalSearchIndex(db, {
          tokenizerVersion: 1,
          directory: "zotero",
          file: "zotero",
          layout: layoutOf(scenario.path),
        }),
      };
    };
    expect(follow().next).toEqual({ _tag: "build", done: 0, pending: 0 });
    index.exec("detach database zotero");
    zotero.db.exec("begin");
    for (let i = 0; i < 500; i++) addItem(zotero, 1, `First synced study ${i}`);
    zotero.db.exec("commit");

    const { db, next } = follow();
    while (writeLocalSearchStep(db, next, 320) > 0);
    index.exec("detach database zotero");

    expect(keyIndexes(index)).toEqual(KEY_INDEXES);
    expect(indexState(index).records).toEqual(storedRecords(scenario.path));
  });

  it("follows an edit in a Zotero file with no sqlite_stat1 by one pass over the items when the edited library holds most of them, and through the index of its keys when it holds few", () => {
    using scenario = openScenarioDatabase((sqlite) => sqlite, {
      storage: "temp-directory",
    });
    const zotero: Zotero = {
      db: scenario.sqlite,
      path: scenario.path,
      counters: true,
    };
    const group = SCENARIO_LIBRARIES.group.libraryID;
    zotero.db.exec("begin");
    for (let i = 0; i < 3000; i++) addItem(zotero, 1, `Tidal study ${i}`);
    addItem(zotero, group, "Tidal methods");
    zotero.db.exec("commit");
    using index = new DatabaseSync(join(scenario.path, "..", "search.sqlite"), {
      allowExtension: true,
    });
    loadSearchTokenizer(index, LIBRARY!);
    const ran: { readonly source: string; readonly args: unknown[] }[] = [];
    const prepare = index.prepare.bind(index);
    index.prepare = (source: string) => {
      const statement = prepare(source);
      for (const method of ["all", "get", "run"] as const) {
        const call = statement[method].bind(statement) as (
          ...args: unknown[]
        ) => never;
        statement[method] = (...args: unknown[]) => {
          ran.push({ source, args });
          return call(...args);
        };
      }
      return statement;
    };
    const follow = () => {
      index
        .prepare("attach database ? as zotero")
        .run(`file:${scenario.path}?mode=ro`);
      const db = connectClient(index);
      const next = followLocalSearchIndex(db, {
        tokenizerVersion: 1,
        directory: "zotero",
        file: "zotero",
        layout: layoutOf(scenario.path),
      });
      while (writeLocalSearchStep(db, next, 320) > 0);
      index.exec("detach database zotero");
      return next;
    };
    follow();
    const followEdit = (libraryID: number) => {
      const [edited] = articles(zotero, libraryID);
      setField(zotero, edited!, ["title", "Tidal currents"]);
      save(zotero, [edited!]);
      ran.length = 0;
      const next = follow();
      const changed = ran.find(({ source }) =>
        source.includes("insert or ignore into temp.localSearchChanges"),
      )!;
      index
        .prepare("attach database ? as zotero")
        .run(`file:${scenario.path}?mode=ro`);
      const plan = index
        .prepare(`explain query plan ${changed.source}`)
        .all(...(changed.args as never[]))
        .map((row) => String(row.detail));
      index.exec("detach database zotero");
      return { next, plan };
    };
    const personal = followEdit(1);
    const lab = followEdit(group);

    expect(
      one<{ n: number }>(
        zotero.db,
        "select count(*) as n from sqlite_schema where name = 'sqlite_stat1'",
      ).n,
    ).toBe(0);
    expect(personal.next).toMatchObject({ _tag: "update", changes: 1 });
    expect(personal.plan).toEqual(
      expect.arrayContaining([
        "SCAN i",
        "SEARCH m USING INTEGER PRIMARY KEY (rowid=?)",
      ]),
    );
    expect(
      personal.plan.filter((detail) =>
        /^SCAN m\b|\(libraryID=\?\)/u.test(detail),
      ),
    ).toEqual([]);
    expect(lab.next).toMatchObject({ _tag: "update", changes: 1 });
    expect(lab.plan).toContain(
      "SEARCH i USING INDEX sqlite_autoindex_items_1 (libraryID=?)",
    );
    expect(lab.plan).not.toContain("SCAN i");
  });

  it.each([
    [
      "a next build stamped with version 2",
      "update itemIndexMeta set value = 2 where key = 'index'",
    ],
    [
      "an earlier build made with no ends tables",
      "drop table itemEnds; drop table unitEnds",
    ],
  ])(
    "rebuilds once an Item Index that %s, and keeps none of its records",
    (_, change) => {
      using scenario = openScenarioDatabase((sqlite) => sqlite, {
        storage: "temp-directory",
      });
      using index = new DatabaseSync(
        join(scenario.path, "..", "search.sqlite"),
        {
          allowExtension: true,
        },
      );
      loadSearchTokenizer(index, LIBRARY!);
      const follow = () => {
        index
          .prepare("attach database ? as zotero")
          .run(`file:${scenario.path}?mode=ro`);
        const db = connectClient(index);
        const next = followLocalSearchIndex(db, {
          tokenizerVersion: 1,
          directory: "zotero",
          file: "zotero",
          layout: layoutOf(scenario.path),
        });
        while (writeLocalSearchStep(db, next, 320) > 0);
        index.exec("detach database zotero");
        return next;
      };
      const indexVersion = () =>
        index
          .prepare("select value from itemIndexMeta where key = 'index'")
          .get()?.value;
      const staleRows = () =>
        index
          .prepare(
            "select count(*) as n from itemIndexItems where key = 'STALE'",
          )
          .get()?.n;
      follow();
      index.exec(change);
      index.exec(
        "insert into itemIndexItems (itemID, libraryID, key, citationKey, modified) values (999999, 1, 'STALE', '', '2026-11-30 00:00:00')",
      );
      expect(staleRows()).toBe(1);

      expect(follow()).toMatchObject({ _tag: "build", done: 0 });

      expect(indexVersion()).toBe(1);
      expect(staleRows()).toBe(0);
      const { records, itemEnds, unpaired } = indexState(index);
      const stored = storedIndex(scenario.path);
      expect(records).toEqual(stored.records);
      expect(itemEnds).toEqual(stored.itemEnds);
      expect(unpaired).toEqual([]);
      expect(follow()).toMatchObject({ _tag: "update", changes: 0 });
    },
  );

  it.each(FORMS)(
    "stores in a %s index the Last Activity of a paper after a change of each input of it",
    (_, form) => {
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
      using index = new DatabaseSync(
        join(scenario.path, "..", "search.sqlite"),
        { allowExtension: true },
      );
      loadSearchTokenizer(index, LIBRARY!);
      const refresh = () => {
        index
          .prepare("attach database ? as zotero")
          .run(`file:${scenario.path}?mode=ro`);
        const db = connectClient(index);
        const next = followLocalSearchIndex(db, {
          tokenizerVersion: 1,
          directory: "zotero",
          file: "zotero",
          layout: layoutOf(scenario.path),
        });
        while (writeLocalSearchStep(db, next, 320) > 0);
        index.exec("detach database zotero");
      };
      const [paper] = childless(zotero);
      const saved = (hour: number) =>
        `2026-11-29 ${String(hour).padStart(2, "0")}:00:00`;
      const added = "2001-01-01 00:00:00";
      const read = "2003-03-03 00:00:00";
      const msOf = (when: string) => sqlSeconds(when) * 1000;
      refresh();
      let attachmentID = 0;
      let noteID = 0;
      let annotationID = 0;
      const steps: readonly (readonly [() => void, string])[] = [
        [
          () => {
            zotero.db
              .prepare("update items set dateAdded = ? where itemID = ?")
              .run(added, paper!);
            save(zotero, [paper!], saved(1));
          },
          added,
        ],
        [
          () => {
            attachmentID = addAttachment(zotero, paper!);
            zotero.db
              .prepare(
                "update itemAttachments set lastRead = ? where itemID = ?",
              )
              .run(sqlSeconds(read), attachmentID);
            stamp(zotero, [attachmentID], { when: saved(2), modified: false });
          },
          read,
        ],
        [
          () => {
            zotero.db
              .prepare(
                "update itemAttachments set linkMode = 4 where itemID = ?",
              )
              .run(attachmentID);
            save(zotero, [attachmentID], saved(3));
          },
          added,
        ],
        [
          () => {
            zotero.db
              .prepare(
                "update itemAttachments set linkMode = 0 where itemID = ?",
              )
              .run(attachmentID);
            save(zotero, [attachmentID], saved(4));
          },
          read,
        ],
        [
          () => {
            noteID = addNote(zotero, paper!, { when: saved(5) });
          },
          saved(5),
        ],
        [() => save(zotero, [noteID], saved(6)), saved(6)],
        [
          () => {
            annotationID = addAnnotation(zotero, attachmentID);
            save(zotero, [annotationID], saved(7));
          },
          saved(7),
        ],
        [() => trash(zotero, annotationID, saved(8)), saved(6)],
        [() => trash(zotero, noteID, saved(9)), read],
        [() => trash(zotero, attachmentID, saved(10)), added],
      ];
      const stored = () =>
        one<{ activity: number }>(
          index,
          "select activity from itemIndexItems where itemID = ?",
          paper!,
        ).activity;
      expect(
        steps.map(([change, expected]) => {
          change();
          refresh();
          return [stored(), msOf(expected)];
        }),
      ).toEqual(steps.map(([, expected]) => [msOf(expected), msOf(expected)]));
    },
  );

  const zotero9 = (scenario: { sqlite: DatabaseSync; path: string }) => {
    const zotero: Zotero = {
      db: scenario.sqlite,
      path: scenario.path,
      counters: false,
    };
    const path = join(scenario.path, "..", "search.sqlite");
    const index = new DatabaseSync(path, { allowExtension: true });
    loadSearchTokenizer(index, LIBRARY!);
    const refresh = (now: string) => {
      index
        .prepare("attach database ? as zotero")
        .run(`file:${scenario.path}?mode=ro`);
      const db = connectClient(index);
      const next = followLocalSearchIndex(
        db,
        {
          tokenizerVersion: 1,
          directory: "zotero",
          file: "zotero",
          layout: layoutOf(scenario.path),
        },
        toInstant(DateTime.makeUnsafe(now)),
      );
      const candidates = index
        .prepare("select itemID from temp.localSearchChanges")
        .all()
        .map((row) => Number(row.itemID));
      const kept = indexRecords(index).length;
      while (writeLocalSearchStep(db, next, 320) > 0);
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
          Effect.gen(function* () {
            const reads = yield* openReads(config);
            const { drained } = yield* drainsOf(reads);
            yield* searchUntilBuilt(reads, "");
            yield* drained;
          }),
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
