import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import type { Sql } from "@zotlit/sqlite";

import { changedItemsSince } from "./item-changes.ts";

import { connectClient } from "#desktop/node-client.ts";

describe("changedItemsSince", () => {
  it("reads the items in one table pass for each statement, and the library versions once", () => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(`
      create table items (itemID integer primary key, libraryID int not null, key text not null,
        version int not null default 0, clientVersion int not null default 0,
        clientDateModified text not null, unique (libraryID, key));
      create table itemAttachments (itemID integer primary key, parentItemID int);
      create table itemNotes (itemID integer primary key, parentItemID int);
      create table groups (groupID integer primary key, libraryID int not null unique);
      insert into items (libraryID, key, clientDateModified) values
        (1, 'AAAA2345', '2023-01-01 00:00:00'), (2, 'BBBB2345', '2024-01-01 00:00:00');
    `);
    const statements: Sql[] = [];
    const db = connectClient(sqlite, (statement) => statements.push(statement));

    const { mark } = changedItemsSince(db, null, 1000);
    sqlite.exec("update items set clientVersion = 3 where key = 'BBBB2345'");
    const { items } = changedItemsSince(db, mark, 1000);
    const plans = statements.map(({ text, values }) =>
      sqlite
        .prepare(`explain query plan ${text}`)
        .all(...values)
        .map((row) => String(row.detail)),
    );
    sqlite.close();

    expect(items).toEqual([{ key: "BBBB2345", groupID: null }]);
    const itemScans = plans.flat().filter((line) => /^SCAN i\b/.test(line));
    expect(itemScans).toEqual(["SCAN i", "SCAN i", "SCAN i"]);
    const changed = plans.find((plan) => plan.includes("MATERIALIZE mark"))!;
    expect(
      changed.findIndex((line) => line.includes("json_each")),
    ).toBeLessThan(changed.indexOf("SCAN i"));
  });
});
