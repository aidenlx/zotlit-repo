import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import type { Sql } from "@zotlit/sqlite";

import { getCitableItems } from "./citable-items.ts";

import { connectClient } from "#desktop/node-client.ts";

let sqlite: DatabaseSync;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  createFixtureSchema(sqlite);
  sqlite.exec(`
    insert into libraries (libraryID, type, editable, filesEditable)
      values (1, 'user', 1, 1), (2, 'group', 1, 1);
    insert into itemTypes (itemTypeID, typeName) values (1, 'journalArticle');
    insert into items (itemID, itemTypeID, libraryID, key)
      values (1, 1, 1, 'AAAAAAAA'), (2, 1, 2, 'BBBBBBBB'), (3, 1, 1, 'CCCCCCCC');
    create unique index if not exists items_library_key on items(libraryID, key);
  `);
});

afterEach(() => {
  sqlite.close();
});

it("reads each step of the citable items in the order of the item IDs, with no sort of the items after it", () => {
  const statements: Sql[] = [];
  const db = connectClient(sqlite, (statement) => statements.push(statement));
  expect(
    getCitableItems(db, { after: 1, limit: 1 }).map(({ itemID }) => itemID),
  ).toEqual([2]);
  const { text, values } = statements[0]!;
  const plan = sqlite
    .prepare(`EXPLAIN QUERY PLAN ${text}`)
    .all(...values)
    .map((row) => row.detail)
    .join("\n");
  expect(plan).toContain("SEARCH i USING INTEGER PRIMARY KEY (rowid>?)");
  expect(plan).not.toContain("TEMP B-TREE FOR ORDER BY");
});
