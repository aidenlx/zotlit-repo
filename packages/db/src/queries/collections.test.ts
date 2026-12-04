import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import { drizzle } from "drizzle-orm/node-sqlite";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { countStatements, createFixtureSchema } from "@zotlit/db-testing";

import { collectionNodesByLibraryQuery } from "./collections.ts";

import { relations } from "#drizzle/relations.ts";
import { getItemCollections } from "#lib/zt-collection.ts";

let sqlite: DatabaseSync;
let db: NodeDatabaseClient;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  seed(sqlite);
  db = drizzle({ client: sqlite, relations });
});

afterEach(() => {
  sqlite.close();
});

describe("collectionNodesByLibraryQuery", () => {
  it("returns only non-trashed nodes in the library", () => {
    const ids = collectionNodesByLibraryQuery
      .prepared(db)
      .all({ libraryID: 1 })
      .map((row) => row.collectionID)
      .toSorted((a, b) => a - b);

    expect(ids).toEqual([100, 101, 103, 104]);
  });
});

describe("getItemCollections", () => {
  it("resolves root→leaf paths, sorted by name within each item", () => {
    const result = getItemCollections(db, [1, 2, 3]);

    expect(result.get(1)?.map((c) => [c.name, c.path])).toEqual([
      ["Deep", ["Deep"]],
      ["Reading", ["Research", "Reading"]],
      ["Research", ["Research"]],
    ]);
    expect(result.get(2)?.map((c) => [c.name, c.path])).toEqual([
      ["Standalone", ["Standalone"]],
    ]);
    expect(result.get(3)).toEqual([]);
  });

  it("truncates a live collection's path at a trashed ancestor", () => {
    const deep = getItemCollections(db, [1]).get(1)?.[0];

    expect(deep).toEqual({ key: "COLL0103", name: "Deep", path: ["Deep"] });
  });

  it("reads the paths of every requested item, across Libraries, in one statement", () => {
    sqlite.exec(`
      insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
        values (4, 1, '2024-01-04 00:00:00', '2024-01-04 00:00:00', 2, 'ITEM4');
      insert into collections (collectionID, collectionName, parentCollectionID, libraryID, key)
        values (201, 'Other child', 200, 2, 'COLL0201');
      insert into collectionItems (collectionID, itemID) values (201, 4);
    `);
    const statements = countStatements(sqlite);

    const result = getItemCollections(db, [4, 2, 1]);

    expect(statements()).toBe(1);
    expect([...result.keys()]).toEqual([4, 2, 1]);
    expect(result.get(4)?.map((c) => c.path)).toEqual([
      ["Other library", "Other child"],
    ]);
    expect(result.get(1)?.map((c) => c.name)).toEqual([
      "Deep",
      "Reading",
      "Research",
    ]);
  });

  it("reads the memberships again on each call", () => {
    expect(getItemCollections(db, [1]).get(1)).toHaveLength(3);

    sqlite.exec("delete from collectionItems where itemID = 1");

    expect(getItemCollections(db, [1]).get(1)).toEqual([]);
  });

  it("returns the whole path of a collection 70 levels deep", () => {
    const levels = Array.from({ length: 70 }, (_, n) => 300 + n);
    const rows = levels.map(
      (id, n) =>
        `insert into collections (collectionID, collectionName, parentCollectionID, libraryID, key)
          values (${id}, 'L${n}', ${n === 0 ? "null" : id - 1}, 2, 'DEEP${String(n).padStart(4, "0")}');`,
    );
    sqlite.exec(
      `${rows.join("\n")}\ninsert into collectionItems (collectionID, itemID) values (369, 2);`,
    );

    const deep = getItemCollections(db, [2])
      .get(2)
      ?.find((collection) => collection.key === "DEEP0069");

    expect(deep?.path).toEqual(levels.map((_, n) => `L${n}`));
  });

  it("executes no statement for an empty list", () => {
    const statements = countStatements(sqlite);

    expect(getItemCollections(db, [])).toEqual(new Map());
    expect(statements()).toBe(0);
  });
});

function seed(sqlite: DatabaseSync): void {
  createFixtureSchema(sqlite);
  sqlite.exec(`
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
      values
        (1, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ITEM1'),
        (2, 1, '2024-01-02 00:00:00', '2024-01-02 00:00:00', 1, 'ITEM2'),
        (3, 1, '2024-01-03 00:00:00', '2024-01-03 00:00:00', 1, 'TRASH');

    insert into deletedItems (itemID, dateDeleted) values (3, '2024-01-03 00:00:01');

    insert into collections (collectionID, collectionName, parentCollectionID, libraryID, key)
      values
        (100, 'Research', null, 1, 'COLL0100'),
        (101, 'Reading', 100, 1, 'COLL0101'),
        (102, 'Archive', 100, 1, 'COLL0102'),
        (103, 'Deep', 102, 1, 'COLL0103'),
        (104, 'Standalone', null, 1, 'COLL0104'),
        (105, 'Trashed top', null, 1, 'COLL0105'),
        (200, 'Other library', null, 2, 'COLL0200');

    -- 102 "Archive" is trashed but its live child 103 "Deep" was restored /
    -- reparented, so 103 stays out of deletedCollections (live under trashed).
    insert into deletedCollections (collectionID, dateDeleted)
      values
        (102, '2024-02-01 00:00:00'),
        (105, '2024-02-01 00:00:00');

    insert into collectionItems (collectionID, itemID)
      values
        (100, 1),
        (101, 1),
        (103, 1),
        (105, 1),
        (102, 2),
        (104, 2),
        (100, 3);
  `);
}
