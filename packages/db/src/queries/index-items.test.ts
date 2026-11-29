import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import { drizzle } from "drizzle-orm/node-sqlite";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";

import {
  getIndexedItemRowsRange,
  getIndexedItemCount,
  getIndexedItemsByID,
  getIndexedItemsByLibrary,
  getItemIDBounds,
} from "./index-items.ts";

import { relations } from "#drizzle/relations.ts";
import { USER_LIBRARY_ID } from "#lib/constants.ts";

let sqlite: DatabaseSync;
let db: NodeDatabaseClient;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  seedFixture(sqlite);
  db = drizzle({ client: sqlite, relations });
});

afterEach(() => {
  sqlite.close();
});

describe("getIndexedItemRowsRange", () => {
  it("bounds the rowid scan while filtering Library, child Items, and trash", () => {
    sqlite.exec(`
      insert into libraries (libraryID, type, editable, filesEditable)
        values (2, 'group', 1, 1);
      update items set libraryID = 2 where itemID = 2;
      create unique index items_library_key on items(libraryID, key);
    `);
    const queries: { sql: string; params: unknown[] }[] = [];
    db = drizzle({
      client: sqlite,
      relations,
      logger: {
        logQuery(sql, params) {
          queries.push({ sql, params });
        },
      },
    });
    expect(
      getIndexedItemRowsRange(db, 1, { from: 1, to: 8 }).map(
        (row) => row.itemID,
      ),
    ).toEqual([1, 7]);
    expect(
      getIndexedItemRowsRange(db, 1, { from: 1, to: 7 }).map(
        (row) => row.itemID,
      ),
    ).toEqual([1]);
    expect(
      getIndexedItemRowsRange(db, 1, { from: 7, to: 8 }).map(
        (row) => row.itemID,
      ),
    ).toEqual([7]);
    expect(
      getIndexedItemRowsRange(db, 2, { from: 1, to: 8 }).map(
        (row) => row.itemID,
      ),
    ).toEqual([2]);
    expect(
      getIndexedItemRowsRange(db, 3, { from: 1, to: 8 }).map(
        (row) => row.itemID,
      ),
    ).toEqual([]);
    const query = queries[0]!;
    const details = sqlite
      .prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
      .all(...(query.params as (string | number)[]))
      .map((row) => row.detail)
      .join("\n");
    expect(details).toContain(
      "SEARCH d0 USING INTEGER PRIMARY KEY (rowid>? AND rowid<?)",
    );
    expect(details).not.toContain("TEMP B-TREE");
  });
});

describe("getIndexedItemCount", () => {
  it("counts live top-level Items across user and group Libraries, excluding feeds", () => {
    sqlite.exec(`
      insert into libraries (libraryID, type, editable, filesEditable)
        values (2, 'group', 1, 1), (3, 'feed', 1, 1);
      insert into items (itemID, itemTypeID, libraryID, key)
        values (8, 1, 2, 'GROUP'), (9, 1, 3, 'FEED');
    `);
    expect(getIndexedItemCount(db)).toBe(4);
    sqlite.exec("insert into deletedItems (itemID) values (8)");
    expect(getIndexedItemCount(db)).toBe(3);
  });

  it("scans the Item rows once, without a temporary B-tree", () => {
    const queries: { sql: string; params: unknown[] }[] = [];
    db = drizzle({
      client: sqlite,
      relations,
      logger: {
        logQuery(sql, params) {
          queries.push({ sql, params });
        },
      },
    });
    getIndexedItemCount(db);
    const query = queries[0]!;
    const details = sqlite
      .prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
      .all(...(query.params as (string | number)[]))
      .map((row) => row.detail)
      .join("\n");
    expect(details).toContain("SCAN items");
    expect(details).not.toContain("TEMP B-TREE");
  });
});

describe("getIndexedItemsByLibrary", () => {
  it("resolves baseFieldMappingsCombined aliases to canonical columns", () => {
    const byID = new Map(
      getIndexedItemsByLibrary(db, USER_LIBRARY_ID).map((item) => [
        item.itemID,
        item,
      ]),
    );

    expect(byID.get(1)?.publicationTitle).toBe("Journal of Kernels");
    expect(byID.get(2)?.publicationTitle).toBe("Collected Essays");
  });

  it("orders indexed items by dateModified descending", () => {
    const result = getIndexedItemsByLibrary(db, USER_LIBRARY_ID);

    expect(result.map((item) => item.key)).toEqual([
      "NEWEST",
      "BOOKSEC",
      "ARTICLE",
    ]);
    for (let index = 1; index < result.length; index++) {
      expect(
        result[index - 1]!.dateModified.epochMilliseconds,
      ).toBeGreaterThanOrEqual(result[index]!.dateModified.epochMilliseconds);
    }
  });

  it("excludes child item types and tombstoned items", () => {
    const result = getIndexedItemsByLibrary(db, USER_LIBRARY_ID);

    expect(result.map((item) => item.key)).not.toContain("DELETED");
    expect(
      result.some((item) =>
        ["attachment", "note", "annotation"].includes(item.itemType),
      ),
    ).toBe(false);
  });
});

describe("getIndexedItemsByID", () => {
  it("keeps request order, duplicates and field aliases while filtering child and deleted items", () => {
    const items = getIndexedItemsByID(db, [2, 999, 1, 3, 4, 5, 6, 2]);
    expect(
      items.map(({ key, publicationTitle }) => [key, publicationTitle]),
    ).toEqual([
      ["BOOKSEC", "Collected Essays"],
      ["ARTICLE", "Journal of Kernels"],
      ["BOOKSEC", "Collected Essays"],
    ]);
  });
});

describe("getItemIDBounds", () => {
  it("has no bounds for a Library without Items", () => {
    expect(getItemIDBounds(db, 3)).toBeNull();
  });
});

function seedFixture(sqlite: DatabaseSync): void {
  createFixtureSchema(sqlite);
  sqlite.exec(`
    insert into libraries (libraryID, type, editable, filesEditable)
      values (1, 'user', 1, 1);

    insert into itemTypes (itemTypeID, typeName)
      values
        (1, 'journalArticle'),
        (2, 'attachment'),
        (3, 'note'),
        (4, 'annotation'),
        (5, 'bookSection');

    insert into fieldsCombined (fieldID, fieldName, custom)
      values
        (10, 'title', 0),
        (11, 'citationKey', 0),
        (12, 'date', 0),
        (13, 'publicationTitle', 0),
        (20, 'bookTitle', 0);

    insert into baseFieldMappingsCombined (itemTypeID, baseFieldID, fieldID)
      values (5, 13, 20);

    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
      values
        (1, 1, '2024-01-01 00:00:00', '2024-02-01 00:00:00', 1, 'ARTICLE'),
        (2, 5, '2024-01-01 00:00:00', '2024-06-01 00:00:00', 1, 'BOOKSEC'),
        (3, 1, '2024-01-01 00:00:00', '2024-03-01 00:00:00', 1, 'DELETED'),
        (4, 2, '2024-01-01 00:00:00', '2024-04-01 00:00:00', 1, 'ATTACH'),
        (5, 3, '2024-01-01 00:00:00', '2024-05-01 00:00:00', 1, 'NOTE'),
        (6, 4, '2024-01-01 00:00:00', '2024-06-02 00:00:00', 1, 'ANNOT'),
        (7, 1, '2024-01-01 00:00:00', '2025-01-01 00:00:00', 1, 'NEWEST');

    insert into deletedItems (itemID, dateDeleted)
      values (3, '2024-03-02 00:00:00');

    insert into itemDataValues (valueID, value)
      values
        (100, 'Alpha kernels'),
        (101, 'Journal of Kernels'),
        (102, 'Chapter title'),
        (103, 'Collected Essays'),
        (104, 'Deleted item'),
        (105, 'Attachment item'),
        (106, 'Note item'),
        (107, 'Annotation item'),
        (108, 'Newest article'),
        (109, 'Latest journal');

    insert into itemData (itemID, fieldID, valueID)
      values
        (1, 10, 100),
        (1, 13, 101),
        (2, 10, 102),
        (2, 20, 103),
        (3, 10, 104),
        (4, 10, 105),
        (5, 10, 106),
        (6, 10, 107),
        (7, 10, 108),
        (7, 13, 109);
  `);
}
