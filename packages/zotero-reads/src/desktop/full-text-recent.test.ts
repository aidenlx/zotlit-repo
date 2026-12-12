import type { ZoteroReadsClient } from "#contract/rpc.ts";
import type { Connection } from "#worker/connection.ts";
import type { FullTextRequest } from "#worker/full-text.ts";
import type { ItemSearch } from "#worker/item-search.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { layer } from "@effect/vitest";
import type { FileSystem } from "effect";
import {
  Context,
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Stream,
} from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { getIndexedItemsByID } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { connectClient } from "@zotlit/db/client/node";
import {
  followLocalSearchIndex,
  writePendingSearchRecords,
} from "@zotlit/db/search";
import type { LibraryLogRecord } from "@zotlit/shared/logging";
import { setLibraryLogSink } from "@zotlit/shared/logging";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import {
  FIXTURE_LIBRARY,
  searchSource,
  withSearchTokenizer,
} from "#__fixtures__/full-text-search.ts";
import { fileConfig } from "#__fixtures__/in-process.ts";
import { MATCH_RULE_PAPERS, matchRuleSeed } from "#__fixtures__/match-rules.ts";
import {
  mobileWebApiSource,
  nodeWebApiSource,
  seededApi,
} from "#__fixtures__/web-api.ts";
import { layerLocalItemSearch } from "#desktop/local-search.ts";
import { snapshotRevision } from "#desktop/snapshot-revision.ts";
import { layerSource } from "#desktop/source.ts";
import { fullTextSearch } from "#worker/full-text.ts";
import { makeInProcessClient } from "#worker/in-process.ts";
import { layerFullTextItemSearch } from "#worker/item-search.ts";
import { layerAbsentFileSystem } from "#worker/serve-web-api.ts";

const searchNow = (db: ZoteroDatabase, request: FullTextRequest) =>
  Effect.runSync(fullTextSearch((f) => Effect.sync(() => f(db)), request));

const GROUP_IDS = [501, 502, 503];
const ITEMS_PER_GROUP = 15;

const KEY_ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";

const groupKey = (groupID: number, item: number) =>
  `GRP${KEY_ALPHABET[GROUP_IDS.indexOf(groupID)]}ZZ${KEY_ALPHABET[item]}Z`;

function groupSeed(): string {
  const libraries = GROUP_IDS.map(
    (groupID, index) => `(${index + 2}, 'group', 1, 1)`,
  );
  const groups = GROUP_IDS.map(
    (groupID, index) => `(${groupID}, ${index + 2}, 'Group ${groupID}', '', 1)`,
  );
  const items = GROUP_IDS.flatMap((groupID, index) =>
    Array.from(
      { length: ITEMS_PER_GROUP },
      (_, item) =>
        `(${10_000 + index * 100 + item}, 1, '2001-01-01 00:00:00', '2001-01-01 00:00:00', ${index + 2}, '${groupKey(groupID, item)}')`,
    ),
  );
  return `
    insert into libraries (libraryID, type, version, clientVersion) values ${libraries.join(", ")};
    insert into groups (groupID, libraryID, name, description, version) values ${groups.join(", ")};
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values ${items.join(", ")};
  `;
}

function recentSearch(usedPerGroup: number) {
  using sqlite = new DatabaseSync(":memory:", { allowExtension: true });
  withSearchTokenizer(sqlite);
  createFixtureSchema(sqlite);
  sqlite.exec(matchRuleSeed(MATCH_RULE_PAPERS));
  sqlite.exec(groupSeed());
  let groupReads = 0;
  const db = connectClient(sqlite, {
    logger: {
      logQuery: (query) => {
        if (/\bgroups\b/u.test(query)) groupReads++;
      },
    },
  });
  followLocalSearchIndex(db, searchSource(db));
  while (db.transaction((tx) => writePendingSearchRecords(tx, 500)) > 0);
  const used = GROUP_IDS.flatMap((groupID) =>
    Array.from({ length: usedPerGroup }, (_, item) =>
      formatIndexedKey(groupKey(groupID, item), groupID),
    ),
  );
  groupReads = 0;
  const hits = searchNow(db, {
    libraryIDs: [1, 2, 3, 4],
    query: "",
    limit: 50,
    slipTerms: 8,
    uses: Object.fromEntries(
      used.map((indexedKey, rank) => [indexedKey, 2_000_000_000_000 - rank]),
    ),
  });
  return {
    groupReads,
    first: hits.slice(0, used.length).map((hit) => hit.key),
    used: used.map((indexedKey) => indexedKey.split("g")[0]),
  };
}

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the recent list of the full-text index${FIXTURE_LIBRARY === null ? " (skipped: no Search Tokenizer library for this host)" : ""}`,
  () => {
    it("reads the group libraries once however many group items the ledger names", () => {
      const few = recentSearch(1);
      const many = recentSearch(ITEMS_PER_GROUP);
      expect(few.first).toEqual(few.used);
      expect(many.first).toEqual(many.used);
      expect(few.groupReads).toBeGreaterThan(0);
      expect(many.groupReads).toBe(few.groupReads);
    });
  },
);

const directory = mkdtempSync(join(tmpdir(), "zotlit-recent-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function localFile() {
  const databasePath = join(
    mkdtempSync(join(directory, "zotero-")),
    "zotero.sqlite",
  );
  using db = new DatabaseSync(databasePath);
  createFixtureSchema(db);
  db.exec(matchRuleSeed(MATCH_RULE_PAPERS));
  return {
    ...fileConfig(databasePath, null),
    searchIndex:
      FIXTURE_LIBRARY === null
        ? null
        : {
            library: FIXTURE_LIBRARY,
            version: 1,
            path: join(databasePath, "..", "search.sqlite"),
          },
  };
}

class RecentReads extends Context.Service<RecentReads, ZoteroReadsClient>()(
  "zotlit/zotero-reads/RecentReads",
) {}

const LOCAL = localFile();
const logged: LibraryLogRecord[] = [];
setLibraryLogSink((record) => logged.push(record));
afterAll(() => setLibraryLogSink(undefined));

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
        reads.SearchItems({ libraryIDs: [1], query: "", limit: 5 }),
      );
      if (
        answer._tag === "Success" ||
        answer.failure._tag !== "SearchIndexBuilding"
      )
        return yield* Fiber.interrupt(ready);
      yield* Fiber.join(ready);
    }
  });

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the recent list of the local Zotero database${FIXTURE_LIBRARY === null ? " (skipped: no Search Tokenizer library for this host)" : ""}`,
  () => {
    layer(
      Layer.effect(RecentReads)(
        Effect.tap(
          makeInProcessClient({
            snapshotRevision,
            itemSearch: layerLocalItemSearch(LOCAL),
          }),
          indexBuilt,
        ),
      ).pipe(
        Layer.provide(
          layerSource({ initial: LOCAL }).pipe(
            Layer.provideMerge(NodeFileSystem.layer),
          ),
        ),
      ),
    )((it) => {
      it.effect(
        "lists the papers by activity and reads no layout on the index file",
        () =>
          Effect.gen(function* () {
            const reads = yield* RecentReads;
            const hits = yield* reads.SearchItems({
              libraryIDs: [1],
              query: "",
              limit: 5,
            });
            expect(hits.map((hit) => hit.item.key)).toEqual(
              MATCH_RULE_PAPERS.map((paper) => paper.key)
                .sort()
                .slice(0, 5),
            );
            expect(
              logged
                .filter((record) => record.level === "warn")
                .map((record) => record.message),
            ).toEqual([]);
          }),
      );
    });
  },
);

const day = (date: number) => `2024-01-0${date} 00:00:00`;
const instant = (date: number) =>
  DateTime.toEpochMillis(DateTime.makeUnsafe(`2024-01-0${date}T00:00:00Z`));
const seconds = (date: number) => instant(date) / 1000;

const CHILDREN_SEED = `
  insert into itemTypes (itemTypeID, typeName)
    values (3, 'attachment'), (4, 'note'), (5, 'annotation');
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    (5001, 3, '${day(1)}', '${day(1)}', 1, 'ATTACH01'),
    (5002, 4, '${day(4)}', '${day(4)}', 1, 'NOTE0002'),
    (5003, 3, '${day(1)}', '${day(1)}', 1, 'ATTACH03'),
    (5004, 5, '${day(6)}', '${day(6)}', 1, 'MARK0003'),
    (5005, 4, '${day(9)}', '${day(9)}', 1, 'TRASH004'),
    (5006, 4, '${day(2)}', '${day(2)}', 1, 'NOTE0004'),
    (5007, 3, '${day(1)}', '${day(1)}', 1, 'TRASH005'),
    (5008, 5, '${day(8)}', '${day(8)}', 1, 'MARK0005'),
    (5009, 4, '${day(3)}', '${day(3)}', 1, 'NOTE0005'),
    (5010, 3, '${day(1)}', '${day(1)}', 1, 'ATTACH06'),
    (5011, 5, '${day(9)}', '${day(9)}', 1, 'TRASH006');
  insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path, lastRead) values
    (5001, 1, 0, 'application/pdf', 'storage:one.pdf', ${seconds(5)}),
    (5003, 3, 0, 'application/pdf', 'storage:three.pdf', null),
    (5007, 5, 0, 'application/pdf', 'storage:five.pdf', ${seconds(9)}),
    (5010, 6, 0, 'application/pdf', 'storage:six.pdf', ${seconds(1)});
  insert into itemNotes (itemID, parentItemID, note, title) values
    (5002, 2, '<div class="zotero-note znv1"><p>Note two</p></div>', 'Note two'),
    (5005, 4, '<div class="zotero-note znv1"><p>Trashed note</p></div>', 'Trashed note'),
    (5006, 4, '<div class="zotero-note znv1"><p>Note four</p></div>', 'Note four'),
    (5009, 5, '<div class="zotero-note znv1"><p>Note five</p></div>', 'Note five');
  insert into itemAnnotations (itemID, parentItemID, type, text, sortIndex, position, isExternal) values
    (5004, 5003, 1, 'Passage three', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}', 0),
    (5008, 5007, 1, 'Passage five', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}', 0),
    (5011, 5010, 1, 'Passage six', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}', 0);
  insert into deletedItems (itemID) values (5005), (5007), (5011);
`;

const CHILD_SEED = matchRuleSeed(MATCH_RULE_PAPERS) + CHILDREN_SEED;
const paper = (index: number) => MATCH_RULE_PAPERS[index]!.key;
const BY_ACTIVITY = [2, 0, 1, 4, 3, 5].map(paper);
const USED = { [formatIndexedKey(paper(6), undefined)]: instant(7) };
const CITED = [formatIndexedKey(paper(7), undefined)];
const RECENT = [paper(7), paper(6), ...BY_ACTIVITY];

function childLibrary(): string {
  const path = join(mkdtempSync(join(directory, "children-")), "zotero.sqlite");
  using db = new DatabaseSync(path);
  createFixtureSchema(db);
  db.exec(CHILD_SEED);
  return path;
}

const CHILD_FILE = (() => {
  const databasePath = childLibrary();
  return {
    ...fileConfig(databasePath, null),
    searchIndex:
      FIXTURE_LIBRARY === null
        ? null
        : {
            library: FIXTURE_LIBRARY,
            version: 1,
            path: join(databasePath, "..", "search.sqlite"),
          },
  };
})();

const CHILD_SOURCES: readonly (readonly [
  name: string,
  skip: boolean,
  source: () => Layer.Layer<Connection | FileSystem.FileSystem>,
  itemSearch: Layer.Layer<ItemSearch, never, Connection>,
])[] = [
  [
    "the local Zotero database",
    FIXTURE_LIBRARY === null,
    () =>
      layerSource({ initial: CHILD_FILE }).pipe(
        Layer.provideMerge(NodeFileSystem.layer),
      ),
    layerLocalItemSearch(CHILD_FILE),
  ],
  [
    "the online library on desktop",
    FIXTURE_LIBRARY === null,
    () =>
      Layer.merge(
        nodeWebApiSource(
          seededApi(CHILD_SEED, { userID: 42, username: "reader" }),
          {
            directory: mkdtempSync(join(directory, "replica-")),
            searchTokenizer:
              FIXTURE_LIBRARY === null
                ? null
                : { library: FIXTURE_LIBRARY, version: 1 },
          },
        ),
        layerAbsentFileSystem,
      ),
    layerFullTextItemSearch({ slipTerms: 8 }),
  ],
  [
    "the online library on the SQLite Engine",
    false,
    () =>
      Layer.merge(
        mobileWebApiSource(
          seededApi(CHILD_SEED, { userID: 42, username: "reader" }),
        ),
        layerAbsentFileSystem,
      ),
    layerFullTextItemSearch({ slipTerms: 8 }),
  ],
];

describe("the Last Activity of the reader in the child library", () => {
  it("orders the papers with children as the worked dates say", () => {
    using sqlite = new DatabaseSync(childLibrary(), { readOnly: true });
    const activity = new Map(
      getIndexedItemsByID(connectClient(sqlite), [1, 2, 3, 4, 5, 6]).map(
        (item) => [item.key, item.lastActivity],
      ),
    );
    expect(
      [0, 1, 2, 3, 4, 5]
        .map(paper)
        .toSorted((a, b) => activity.get(b)! - activity.get(a)!),
    ).toEqual(BY_ACTIVITY);
  });
});

for (const [name, skip, source, itemSearch] of CHILD_SOURCES)
  describe.skipIf(skip)(
    `the recent list of ${name} with child items${skip ? " (skipped: no Search Tokenizer library for this host)" : ""}`,
    () => {
      layer(
        Layer.effect(RecentReads)(
          Effect.tap(
            makeInProcessClient({ snapshotRevision, itemSearch }),
            indexBuilt,
          ),
        ).pipe(Layer.provide(source())),
      )((it) => {
        it.effect(
          "lists the cited and used papers first, then the papers by the Last Activity of their children",
          () =>
            Effect.gen(function* () {
              const reads = yield* RecentReads;
              const hits = yield* reads.SearchItems({
                libraryIDs: [1],
                query: "",
                limit: 50,
                uses: USED,
                cited: CITED,
              });
              expect(
                hits.slice(0, RECENT.length).map((hit) => hit.item.key),
              ).toEqual(RECENT);
            }),
        );
      });
    },
  );

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the statement of the recent list${FIXTURE_LIBRARY === null ? " (skipped: no Search Tokenizer library for this host)" : ""}`,
  () => {
    it("walks the activity index with no sort and reads no Zotero table", () => {
      using sqlite = new DatabaseSync(":memory:", { allowExtension: true });
      withSearchTokenizer(sqlite);
      createFixtureSchema(sqlite);
      sqlite.exec(CHILD_SEED);
      const statements: string[] = [];
      const db = connectClient(sqlite, {
        logger: {
          logQuery: (query) => {
            if (query.includes("from itemIndexItems")) statements.push(query);
          },
        },
      });
      followLocalSearchIndex(db, searchSource(db));
      while (db.transaction((tx) => writePendingSearchRecords(tx, 500)) > 0);
      statements.length = 0;
      searchNow(db, {
        libraryIDs: [1],
        query: "",
        limit: 50,
        slipTerms: 8,
      });
      const plans = [...new Set(statements)].map((statement) =>
        sqlite
          .prepare(`explain query plan ${statement}`)
          .all()
          .map((row) => String(row.detail)),
      );
      expect(plans).toHaveLength(1);
      const [plan] = plans;
      expect(plan).toContain("SCAN d USING COVERING INDEX itemIndexActivity");
      expect(plan!.filter((detail) => detail.includes("TEMP B-TREE"))).toEqual(
        [],
      );
      expect(
        plan!.filter(
          (detail) =>
            /^(?:SCAN|SEARCH) /u.test(detail) &&
            !/^(?:SCAN|SEARCH) (?:d|json_each)\b/u.test(detail),
        ),
      ).toEqual([]);
    });
  },
);
