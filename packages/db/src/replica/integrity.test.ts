import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { exportWebApiLibraries } from "@zotlit/db-testing/web-api";
import type { WebApiLibraryExport } from "@zotlit/db-testing/web-api";
import { loadSqliteWasm } from "@zotlit/drizzle-sqlite-wasm";
import { isSingleFieldCreator } from "@zotlit/zotero-api";
import type { Item as WebApiItem } from "@zotlit/zotero-api";

import type { ReplicaClient } from "./__fixtures__/parity.ts";
import { openNodeReplica } from "./__fixtures__/parity.ts";
import type {
  ReplicaCheckOptions,
  ReplicaRule,
} from "./__fixtures__/replica-invariants.ts";
import { LINKS, replicaViolations } from "./__fixtures__/replica-invariants.ts";
import { writeRecords } from "./__fixtures__/write-records.ts";
import { createReplica } from "./create.ts";
import { upsertGroupLibrary } from "./libraries.ts";
import { BUILD_TABLES } from "./sync-tables.ts";

import { connectClient } from "#desktop/node-client.ts";
import { relations } from "#drizzle/relations.ts";

const require = createRequire(import.meta.url);
const sqliteWasm = await loadSqliteWasm({
  wasm: readFileSync(require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm")),
  storage: "memory",
});

let wasmFiles = 0;
const CLIENTS: readonly [string, () => ReplicaClient][] = [
  ["node:sqlite", () => openNodeReplica()],
  [
    "sqlite-wasm",
    () => {
      const database = sqliteWasm.open({
        file: `/integrity-${++wasmFiles}.sqlite`,
        relations,
      });
      return { db: database.db, close: () => database.close() };
    },
  ],
];

const RULE_PROOFS: readonly [
  ReplicaRule,
  readonly string[],
  ReplicaCheckOptions?,
][] = [
  [
    "pass-has-target",
    [
      "insert into replicaSyncLibraries (libraryType, remoteID, state) values ('group', 9, 'downloading')",
    ],
  ],
  [
    "idle-has-no-pass",
    [
      "insert into replicaSyncLibraries (libraryType, remoteID, state, targetVersion) values ('group', 9, 'idle', 5)",
    ],
  ],
  [
    "setting-of-personal-library",
    [
      "insert into replicaSyncSettings (libraryType, remoteID, key, value) values ('group', 9, 'lastRead_g9_ABCDEFGH', 1)",
    ],
  ],
  [
    "account-differs",
    [
      "insert into replicaSyncAccount (account, userID, username) values (1, 7654321, 'reader')",
    ],
  ],
  [
    "pass-is-listed",
    [
      "insert into replicaSyncLibraries (libraryType, remoteID, state, targetVersion, targetNotesAccess) values ('group', 9, 'downloading', 5, 1)",
    ],
    { listed: [] },
  ],
  [
    "value-has-one-link",
    ["insert into itemDataValues (valueID, value) values (999999, 'unlinked')"],
  ],
  [
    "creator-has-one-link",
    [
      "insert into creators (creatorID, firstName, lastName, fieldMode) values (999999, 'A', 'B', 0)",
    ],
  ],
  [
    "link-has-value",
    [
      "delete from itemDataValues where valueID = (select min(valueID) from itemData)",
    ],
  ],
  [
    "link-has-creator",
    [
      "delete from creators where creatorID = (select min(creatorID) from itemCreators)",
    ],
  ],
  ["tag-has-link", ["insert into tags (name) values ('unlinked tag')"]],
  [
    "row-has-parent",
    [
      "update itemNotes set parentItemID = 999998 where itemID = (select min(itemID) from itemNotes)",
    ],
  ],
  [
    "collection-is-not-own-ancestor",
    [
      "update collections set parentCollectionID = (select max(collectionID) from collections) where collectionID = (select min(collectionID) from collections)",
      "update collections set parentCollectionID = (select min(collectionID) from collections) where collectionID = (select max(collectionID) from collections)",
    ],
  ],
  [
    "pending-is-newer",
    [
      "insert into replicaPending (libraryID, objectType, key, parentKey, json) select 1, 'item', key, 'ABSENT99', json_object('version', 0) from items where libraryID = 1 limit 1",
    ],
  ],
  [
    "pending-parent-is-absent",
    [
      "insert into replicaPending (libraryID, objectType, key, parentKey, json) select 1, 'item', 'WAITING1', key, json_object('version', 1) from items where libraryID = 1 limit 1",
    ],
  ],
  [
    "complete-has-no-build-table",
    [
      "create table replicaBuildMembers (itemID integer, collectionID integer, seq integer)",
    ],
    { complete: true },
  ],
  [
    "complete-has-no-pass",
    [
      "insert into replicaSyncLibraries (libraryType, remoteID, state, targetVersion, targetNotesAccess) values ('group', 9, 'complete', 5, 1)",
    ],
    { complete: true },
  ],
  [
    "complete-has-no-account",
    [
      "insert into replicaSyncAccount (account, userID, username) values (1, 1, 'another')",
    ],
    { complete: true },
  ],
  [
    "complete-records-language",
    ["delete from replicaSyncMeta where key = 'zoteroLocale'"],
    { complete: true },
  ],
];

function scenarioRecords(): WebApiLibraryExport[] {
  using desktop = openScenarioDatabase(connectClient, { annotations: true });
  desktop.sqlite.exec(
    `update itemNotes set note = '<div class="zotero-note znv1">' || note || '</div>'`,
  );
  return exportWebApiLibraries(desktop.sqlite, {
    userID: 7654321,
    username: "reader",
  });
}

function renamed(item: WebApiItem): WebApiItem {
  const { data } = item;
  return {
    ...item,
    version: item.version + 1,
    data: {
      ...data,
      version: data.version + 1,
      ...(typeof data.title === "string" ? { title: `${data.title} 2` } : {}),
      creators: data.creators?.map((creator) =>
        isSingleFieldCreator(creator)
          ? { ...creator, name: `${creator.name} 2` }
          : { ...creator, lastName: `${creator.lastName ?? ""} 2` },
      ),
      tags: data.tags?.map((tag) => ({ ...tag, tag: `${tag.tag} 2` })),
    },
  };
}

function count(db: ZoteroDatabase, query: string): number {
  return Number(db.get<{ n: number }>(sql.raw(query))!.n);
}

describe.each(CLIENTS)(
  "a replica on %s with foreign keys off",
  (_, openReplica) => {
    it("keeps no orphan row after re-apply, replacement and deletion", () => {
      const client = openReplica();
      const { db } = client;
      try {
        expect(db.get(sql`pragma foreign_keys`)).toEqual({ foreign_keys: 0 });
        createReplica(db);
        const libraries = scenarioRecords();
        const libraryIDs = libraries.map((library) =>
          library.group ? upsertGroupLibrary(db, library.group) : 1,
        );
        const apply = (
          pick: (
            library: WebApiLibraryExport,
          ) => Parameters<typeof writeRecords>[1],
        ) => {
          for (const library of libraries) {
            const result = writeRecords(db, pick(library));
            expect([...result.pending, ...result.skipped]).toEqual([]);
          }
        };
        const changes = (library: WebApiLibraryExport) => ({
          libraryID: libraryIDs[libraries.indexOf(library)]!,
        });

        apply((library) => ({
          ...changes(library),
          collections: library.collections,
          items: library.items,
        }));
        apply((library) => ({
          ...changes(library),
          collections: library.collections,
          items: library.items,
        }));
        apply((library) => ({
          ...changes(library),
          items: library.items.map(renamed),
        }));

        const parentKeys = new Set(
          libraries.flatMap((library) =>
            library.items.flatMap((item) =>
              typeof item.data.parentItem === "string" &&
              item.data.parentItem !== ""
                ? [item.data.parentItem]
                : [],
            ),
          ),
        );
        const parentCollections = new Set(
          libraries.flatMap((library) =>
            library.collections.flatMap((collection) =>
              collection.data.parentCollection !== ""
                ? [collection.data.parentCollection]
                : [],
            ),
          ),
        );
        const before = count(db, "select count(*) as n from items");
        apply((library) => ({
          ...changes(library),
          deleted: {
            items: library.items
              .filter(
                (item) =>
                  parentKeys.has(item.key) ||
                  (item.data.collections ?? []).length > 0,
              )
              .slice(0, 6)
              .map((item) => item.key),
          },
        }));
        apply((library) => ({
          ...changes(library),
          deleted: {
            collections: library.collections
              .filter((collection) => parentCollections.has(collection.key))
              .map((collection) => collection.key),
          },
        }));
        expect(count(db, "select count(*) as n from items")).toBeLessThan(
          before,
        );
        expect(
          count(
            db,
            "select count(*) as n from collections where parentCollectionID is not null",
          ),
        ).toBe(0);

        expect(
          db.all(
            sql`select value from itemDataValues where valueID not in (select valueID from itemData where valueID is not null)`,
          ),
        ).toEqual([]);
        expect(replicaViolations(db)).toEqual([]);
        expect(
          count(
            db,
            "select count(*) as n from creators where creatorID not in (select creatorID from itemCreators)",
          ),
        ).toBe(0);
        expect(
          count(
            db,
            "select count(*) as n from tags where tagID not in (select tagID from itemTags)",
          ),
        ).toBe(0);
      } finally {
        client.close();
      }
    });

    it("names each parent link for one orphan row in its child table", () => {
      const client = openReplica();
      const { db } = client;
      try {
        createReplica(db);
        db.run(
          sql`create table itemIndexItems (itemID integer primary key, libraryID integer, key text, citationKey text, modified text, activity text)`,
        );
        const libraries = scenarioRecords();
        for (const library of libraries)
          writeRecords(db, {
            libraryID: library.group
              ? upsertGroupLibrary(db, library.group)
              : 1,
            collections: library.collections,
            items: library.items,
          });
        db.run(
          sql`insert into replicaBuildSearch (itemID, libraryID, key, title, shortTitle, creators, venue, year, citationKey, modified)
            select itemID, libraryID, key, '', '', '', '', null, '', '' from items limit 1`,
        );
        db.run(
          sql`insert into replicaBuildMembers (itemID, collectionID) select itemID, collectionID from collectionItems limit 1`,
        );
        db.run(
          sql`insert into itemIndexItems (itemID, libraryID, key, citationKey, modified, activity)
            select itemID, libraryID, key, '', '', null from items limit 1`,
        );
        db.run(
          sql`insert or ignore into relationPredicates (predicate) values ('dc:relation')`,
        );
        db.run(
          sql`insert into itemRelations (itemID, predicateID, object) select (select min(itemID) from items), predicateID, 'http://zotero.org/users/1/items/ABCDEFGH' from relationPredicates where predicate = 'dc:relation'`,
        );
        db.run(
          sql`insert into replicaFileSizes (itemID, size) select itemID, 1000 from itemAttachments limit 1`,
        );
        expect(replicaViolations(db)).toEqual([]);
        const found = LINKS.map(([table, column]) => {
          db.run(sql`savepoint link`);
          db.run(
            sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = 999999
              where ${sql.identifier(column)} = (select ${sql.identifier(column)} from ${sql.identifier(table)} where ${sql.identifier(column)} is not null limit 1)`,
          );
          const keys = replicaViolations(db)
            .filter((violation) => violation.rule === "row-has-parent")
            .map((violation) => violation.key);
          db.run(sql`rollback to link`);
          db.run(sql`release link`);
          return keys.includes(`${table}.${column}=999999`)
            ? null
            : `${table}.${column}`;
        });
        expect(found.filter((link) => link !== null)).toEqual([]);
      } finally {
        client.close();
      }
    });

    it.each(RULE_PROOFS)(
      "names the rule %s for one row that breaks it",
      (rule, setup, options) => {
        const client = openReplica();
        const { db } = client;
        try {
          createReplica(db);
          const [user] = scenarioRecords();
          writeRecords(db, {
            libraryID: 1,
            collections: user!.collections,
            items: user!.items,
          });
          db.run(
            sql`insert or replace into settings (setting, key, value) values ('account', 'userID', 7654321), ('account', 'username', 'reader')`,
          );
          db.run(
            sql`insert or replace into replicaSyncMeta (key, value) values ('zoteroLocale', 'en-US')`,
          );
          for (const table of BUILD_TABLES)
            db.run(sql`drop table if exists ${sql.identifier(table)}`);
          expect(replicaViolations(db, options)).toEqual([]);
          for (const statement of setup) db.run(sql.raw(statement));
          expect(
            replicaViolations(db, options).map((violation) => violation.rule),
          ).toContain(rule);
        } finally {
          client.close();
        }
      },
    );
  },
);
