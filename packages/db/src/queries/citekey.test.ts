import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import type { Sql } from "@zotlit/sqlite";

import { getCitekeyWindow, getLastItemID } from "./citekey.ts";

import { connectClient } from "#desktop/node-client.ts";

let sqlite: DatabaseSync;
let db: NodeDatabaseClient;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  seedFixture(sqlite);
  db = connectClient(sqlite);
});

afterEach(() => {
  sqlite.close();
});

describe("getCitekeyWindow", () => {
  it("reads all Libraries in itemID order with bare keys", () => {
    expect(getCitekeyWindow(db, { afterItemID: 5, throughItemID: 9 })).toEqual([
      { itemID: 6, libraryID: 1, key: "USER2", citekey: "shared2024" },
      { itemID: 7, libraryID: 2, key: "GRP1", citekey: "shared2024" },
      { itemID: 9, libraryID: 2, key: "GRP2", citekey: "groupkey2025" },
    ]);
  });
  it("excludes the lower bound and includes the upper bound", () => {
    expect(
      getCitekeyWindow(db, { afterItemID: 6, throughItemID: 7 }).map(
        (row) => row.itemID,
      ),
    ).toEqual([7]);
  });
  it("excludes absent and empty native citation keys", () => {
    sqlite.exec(
      "insert into itemDataValues (valueID, value) values (106, ''); update itemData set valueID = 106 where itemID = 9",
    );
    expect(getCitekeyWindow(db, { afterItemID: 7, throughItemID: 9 })).toEqual(
      [],
    );
  });
  it("walks gaps through the last Item across every Library", () => {
    const actual: [number, number][] = [];
    for (
      let afterItemID = 0;
      afterItemID < getLastItemID(db);
      afterItemID += 2
    ) {
      actual.push(
        ...getCitekeyWindow(db, {
          afterItemID,
          throughItemID: afterItemID + 2,
        }).map(({ libraryID, itemID }): [number, number] => [
          libraryID,
          itemID,
        ]),
      );
    }
    expect(actual).toEqual([
      [1, 1],
      [1, 6],
      [2, 7],
      [2, 9],
    ]);
  });
  it("range-scans the itemData primary key without an ORDER BY sort", () => {
    const statements: Sql[] = [];
    db = connectClient(sqlite, (statement) => statements.push(statement));
    getCitekeyWindow(db, { afterItemID: 0, throughItemID: 9 });
    const { text, values } = statements[0]!;
    const details = sqlite
      .prepare(`EXPLAIN QUERY PLAN ${text}`)
      .all(...values)
      .map((row) => row.detail)
      .join("\n");
    expect(details).toContain(
      "sqlite_autoindex_itemData_1 (itemID>? AND itemID<?)",
    );
    expect(details).not.toContain("TEMP B-TREE");
  });
});

describe("getLastItemID", () => {
  it("finds the last Item and returns zero for an empty database", () => {
    expect(getLastItemID(db)).toBe(9);
    sqlite.exec("delete from items");
    expect(getLastItemID(db)).toBe(0);
  });
});

function seedFixture(sqlite: DatabaseSync): void {
  createFixtureSchema(sqlite);
  sqlite.exec(`
    insert into libraries (libraryID, type, editable, filesEditable)
      values (1, 'user', 1, 1), (2, 'group', 1, 1);
    insert into groups (groupID, libraryID, name, description, version)
      values (17, 2, 'Shared lab', '', 1);

    insert into itemTypes (itemTypeID, typeName)
      values (1, 'journalArticle');

    insert into fieldsCombined (fieldID, fieldName, custom)
      values (10, 'title', 0), (11, 'citationKey', 0);

    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
      values
        (1, 1, '2024-01-01 00:00:00', '2024-02-01 00:00:00', 1, 'USER1'),
        (2, 1, '2024-01-01 00:00:00', '2024-03-01 00:00:00', 1, 'DELETED'),
        (6, 1, '2024-01-01 00:00:00', '2024-07-01 00:00:00', 1, 'USER2'),
        (7, 1, '2024-01-01 00:00:00', '2025-01-01 00:00:00', 2, 'GRP1'),
        (8, 1, '2024-01-01 00:00:00', '2024-08-01 00:00:00', 1, 'USER3'),
        (9, 1, '2024-01-01 00:00:00', '2025-02-01 00:00:00', 2, 'GRP2');

    insert into deletedItems (itemID, dateDeleted)
      values (2, '2024-03-02 00:00:00');

    insert into itemDataValues (valueID, value)
      values
        (100, 'doe2024alpha'),
        (101, 'gone2024'),
        (102, 'shared2024'),
        (103, 'shared2024'),
        (104, 'groupkey2025'),
        (105, 'title-collision');

    insert into itemData (itemID, fieldID, valueID)
      values
        (1, 11, 100),
        (2, 11, 101),
        (6, 11, 102),
        (7, 11, 103),
        (9, 11, 104),
        (8, 10, 105);
  `);
}
