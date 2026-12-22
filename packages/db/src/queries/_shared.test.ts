import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  countCompiles,
  countStatements,
  createFixtureSchema,
} from "@zotlit/db-testing";
import { sql } from "@zotlit/sqlite";

import { readByKeys } from "./_shared.ts";

import { createClient } from "#desktop/__fixtures__/client.ts";

let db: NodeDatabaseClient;
beforeEach(() => {
  db = createClient(":memory:");
  createFixtureSchema(db.sqlite);
  db.sqlite.exec(`
    insert into items (itemID,itemTypeID,libraryID,key,dateAdded,dateModified) values
      (1,1,1,'FIRST','2024-01-01 00:00:00','2024-01-01 00:00:00'),
      (2,1,1,'SECOND','2024-01-01 00:00:00','2024-01-01 00:00:00'),
      (3,1,2,'FIRST','2024-01-01 00:00:00','2024-01-01 00:00:00');
    insert into itemTags (itemID,tagID,type) values (1,10,0),(1,20,0),(2,30,0);
  `);
});
afterEach(() => db.sqlite.close());

const itemRows = (keys: readonly string[], libraryID: number) =>
  readByKeys(db, keys, {
    statement: (list) =>
      sql<{ itemID: number; key: string }>`select itemID, key from items
        where libraryID = ${libraryID} and key in (select value from json_each(${list}))`,
    keyOf: (row) => row.key,
  });

describe("a read of a list of keys", () => {
  it("omits misses and repeats rows in request order, within the requested Library", () => {
    expect(itemRows(["SECOND", "FIRST", "absent", "SECOND"], 1)).toEqual([
      { itemID: 2, key: "SECOND" },
      { itemID: 1, key: "FIRST" },
      { itemID: 2, key: "SECOND" },
    ]);
    expect(itemRows(["FIRST"], 2)).toEqual([{ itemID: 3, key: "FIRST" }]);
  });

  it("keeps one cached statement as the requested list grows past SQLite's variable limit", () => {
    const statements = countStatements(db.sqlite);
    const compiles = countCompiles(db.sqlite);
    itemRows(["FIRST"], 1);
    const compiled = compiles();
    const before = statements();
    const misses = Array.from({ length: 40_000 }, (_, i) => `missing-${i}`);
    expect(itemRows(["SECOND", ...misses, "FIRST", "SECOND"], 1)).toEqual([
      { itemID: 2, key: "SECOND" },
      { itemID: 1, key: "FIRST" },
      { itemID: 2, key: "SECOND" },
    ]);
    expect(statements() - before).toBe(1);
    expect(compiles()).toBe(compiled);
  });

  it("preserves the query order within each key", () => {
    const rows = readByKeys(db, [2, 1, 99, 1], {
      statement: (list) =>
        sql<{
          itemID: number;
          tagID: number;
        }>`select itemID, tagID from itemTags
          where itemID in (select value from json_each(${list})) order by tagID desc`,
      keyOf: (row) => row.itemID,
    });
    expect(rows.map((row) => row.tagID)).toEqual([30, 20, 10, 20, 10]);
  });

  it("runs no statement for an empty list", () => {
    const statements = countStatements(db.sqlite);
    expect(itemRows([], 1)).toEqual([]);
    expect(statements()).toBe(0);
  });

  it("treats key text as data", () => {
    expect(itemRows(["FIRST') OR 1=1 --", '"FIRST"', "SECOND"], 1)).toEqual([
      { itemID: 2, key: "SECOND" },
    ]);
  });
});
