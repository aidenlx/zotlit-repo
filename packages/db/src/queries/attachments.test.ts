import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  countCompiles,
  countStatements,
  createFixtureSchema,
} from "@zotlit/db-testing";

import {
  getAttachmentFile,
  getAttachmentSyncStates,
  getAttachmentsWithoutFile,
  getAttachmentPathPage,
  getAttachmentByKey,
  getAttachmentsByKey,
  getAttachmentsByParents,
} from "./attachments.ts";

import { connectClient } from "#desktop/node-client.ts";
import { USER_LIBRARY_ID } from "#lib/constants.ts";

let sqlite: DatabaseSync;
let db: NodeDatabaseClient;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  seed(sqlite);
  db = connectClient(sqlite);
});

afterEach(() => {
  sqlite.close();
});

describe("getAttachmentSyncStates", () => {
  const keys = ["ATTA1", "ATTA2", "GONE1"];
  const SYNC_CACHE = `create table if not exists syncCache (
    libraryID int, key text, syncObjectTypeID int, version int, data text)`;
  const serverNames = (md5: string | null, version: number, type = 3) => {
    sqlite.exec(SYNC_CACHE);
    sqlite
      .prepare("insert into syncCache values (?, 'ATTA1', ?, ?, ?)")
      .run(USER_LIBRARY_ID, type, version, JSON.stringify({ data: { md5 } }));
  };

  beforeEach(() => {
    sqlite.exec(`
      update items set version = 7 where key = 'ATTA1';
      update itemAttachments
        set syncState = 1, storageHash = 'v1', path = 'storage:a.pdf'
        where itemID = (select itemID from items where key = 'ATTA1');
      update itemAttachments
        set syncState = null, storageHash = null, path = null
        where itemID = (select itemID from items where key = 'ATTA2');
    `);
  });

  it("gives the facts of each attachment of the library, and state 0 where Zotero wrote none", () => {
    serverNames("v2", 7);
    expect(getAttachmentSyncStates(db, USER_LIBRARY_ID, keys)).toEqual([
      {
        key: "ATTA1",
        syncState: 1,
        linkMode: 0,
        path: "storage:a.pdf",
        syncedMd5: "v1",
        serverMd5: "v2",
      },
      {
        key: "ATTA2",
        syncState: 0,
        linkMode: 2,
        path: null,
        syncedMd5: null,
        serverMd5: null,
      },
    ]);
    expect(getAttachmentSyncStates(db, 99, keys)).toEqual([]);
  });

  it("does not know the md5 of the server when Zotero keeps no answer about this version of the item", () => {
    serverNames("v2", 6);
    serverNames("v2", 7, 1);
    const [file] = getAttachmentSyncStates(db, USER_LIBRARY_ID, keys);
    expect(file).toMatchObject({ syncedMd5: "v1", serverMd5: null });
  });

  it("does not know the md5 of the server in a library with no sync cache", () => {
    const [file] = getAttachmentSyncStates(db, USER_LIBRARY_ID, keys);
    expect(file).toMatchObject({ syncedMd5: "v1", serverMd5: null });
  });
});

describe("getAttachmentsByParents", () => {
  it("returns visible attachments tagged with their parentItemID for caller grouping", () => {
    const result = getAttachmentsByParents(db, [100, 200]);

    expect(result.map((a) => [a.parentItemID, a.key])).toEqual([
      [100, "ATTA1"],
      [100, "ATTA2"],
      [200, "ATTB1"],
    ]);
  });

  it("surfaces path, contentType, and raw linkMode", () => {
    const [first] = getAttachmentsByParents(db, [100]);

    expect(first).toMatchObject({
      key: "ATTA1",
      parentItemID: 100,
      path: "storage:paper.pdf",
      contentType: "application/pdf",
      linkMode: 0,
    });
    expect(typeof first?.dateAdded.epochMilliseconds).toBe("number");
    expect(typeof first?.dateModified.epochMilliseconds).toBe("number");
  });

  it("reads a linked URL from the Attachment's url field", () => {
    expect(getAttachmentsByParents(db, [400])[0]).toMatchObject({
      key: "URLATTCH",
      linkMode: 3,
      path: "https://example.com/article",
    });
  });

  it("returns parents in request order, repeating a repeated parent and leaving misses out", () => {
    expect(
      getAttachmentsByParents(db, [200, 999, 100, 200]).map((a) => a.key),
    ).toEqual(["ATTB1", "ATTA1", "ATTA2", "ATTB1"]);
  });

  it("runs the same cached statements for one parent as for many", () => {
    const statements = countStatements(sqlite);
    const compiles = countCompiles(sqlite);
    const cost = (parentItemIDs: number[]) => {
      const before = statements();
      getAttachmentsByParents(db, parentItemIDs);
      return statements() - before;
    };
    cost([200]);
    expect(cost([100, 200, 400, 999, 100])).toBe(cost([200]));
    const compiled = compiles();
    cost([100, 200, 400, 999, 100]);
    expect(compiles()).toBe(compiled);
  });
});

describe("getAttachmentByKey", () => {
  it("returns a visible attachment by library and key", () => {
    expect(getAttachmentByKey(db, "ATTA1", USER_LIBRARY_ID)).toMatchObject({
      key: "ATTA1",
      parentItemID: 100,
      path: "storage:paper.pdf",
    });
  });

  it("gives an attachment with no parent item a null parent", () => {
    sqlite.exec(`
      insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
        values (500, 2, '2024-01-11 00:00:00', '2024-01-11 00:00:00', 1, 'STANDALN');
      insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
        values (500, null, 0, 'application/pdf', 'storage:loose.pdf');
    `);

    expect(
      getAttachmentByKey(db, "STANDALN", USER_LIBRARY_ID)?.parentItemID,
    ).toBeNull();
  });

  it("returns null for missing, deleted, or other-library attachments", () => {
    expect(getAttachmentByKey(db, "MISSING", USER_LIBRARY_ID)).toBeNull();
    expect(getAttachmentByKey(db, "TRASHED", USER_LIBRARY_ID)).toBeNull();
    expect(getAttachmentByKey(db, "ATTOTHER", USER_LIBRARY_ID)).toBeNull();
  });
});

describe("getAttachmentsByKey", () => {
  it("returns keys in request order, repeating a repeated key and leaving misses, deleted, and other-library attachments out", () => {
    expect(
      getAttachmentsByKey(db, USER_LIBRARY_ID, [
        "ATTB1",
        "MISSING",
        "ATTA1",
        "TRASHED",
        "ATTOTHER",
        "ATTB1",
      ]).map((a) => a.key),
    ).toEqual(["ATTB1", "ATTA1", "ATTB1"]);
  });

  it("answers only from the asked library when two libraries share a key", () => {
    sqlite.exec(`
      update items set key = 'ATTA1' where itemID = 301;
    `);

    expect(
      getAttachmentsByKey(db, USER_LIBRARY_ID, ["ATTA1"]).map((a) => [
        a.itemID,
        a.libraryID,
      ]),
    ).toEqual([[101, USER_LIBRARY_ID]]);
    expect(
      getAttachmentsByKey(db, 2, ["ATTA1"]).map((a) => [a.itemID, a.libraryID]),
    ).toEqual([[301, 2]]);
    expect(getAttachmentByKey(db, "ATTA1", 2)?.itemID).toBe(301);
    expect(getAttachmentByKey(db, "ATTA1", USER_LIBRARY_ID)?.itemID).toBe(101);
  });

  it("runs the same cached statements for one key as for many", () => {
    const statements = countStatements(sqlite);
    const compiles = countCompiles(sqlite);
    const cost = (keys: string[]) => {
      const before = statements();
      getAttachmentsByKey(db, USER_LIBRARY_ID, keys);
      return statements() - before;
    };
    cost(["ATTA1"]);
    expect(cost(["ATTA1", "ATTA2", "ATTB1", "URLATTCH", "MISSING"])).toBe(
      cost(["ATTA1"]),
    );
    const compiled = compiles();
    cost(["ATTA1", "ATTA2", "ATTB1", "URLATTCH", "MISSING"]);
    expect(compiles()).toBe(compiled);
  });
});

describe("getAttachmentFile", () => {
  const MD5 = "0123456789abcdef0123456789abcdef";
  const synced = (itemID: number, md5: unknown, mtime: unknown) =>
    sqlite
      .prepare(
        "update itemAttachments set storageHash = ?, storageModTime = ? where itemID = ?",
      )
      .run(md5 as string | null, mtime as number | null, itemID);

  it("answers the md5 and mtime of the file as last synced, with no size in a Zotero database", () => {
    synced(101, MD5, 1700000000000);
    expect(getAttachmentFile(db, USER_LIBRARY_ID, "ATTA1")).toEqual({
      md5: MD5,
      mtime: 1700000000000,
      size: null,
    });
  });

  it("answers null for a missing, trashed or other-library attachment, and one whose md5 or mtime is not known or not valid", () => {
    for (const itemID of [103, 301]) synced(itemID, MD5, 1700000000000);
    synced(201, MD5, null);
    synced(102, null, 1700000000000);
    synced(401, MD5.toUpperCase(), 1700000000000);
    expect(
      [
        "MISSING",
        "TRASHED",
        "ATTOTHER",
        "ATTB1",
        "ATTA2",
        "URLATTCH",
        "ATTA1",
      ].map((key) => getAttachmentFile(db, USER_LIBRARY_ID, key)),
    ).toEqual([null, null, null, null, null, null, null]);
    synced(101, MD5, -1);
    expect(getAttachmentFile(db, USER_LIBRARY_ID, "ATTA1")).toBeNull();
  });

  it("lists, in one read, the attachments of the library that no sync gave a file, and not a missing, trashed or other-library one, or one with only an md5 or an mtime", () => {
    synced(101, MD5, 1700000000000);
    synced(102, null, 1700000000000);
    synced(201, MD5, null);
    expect(
      getAttachmentsWithoutFile(db, USER_LIBRARY_ID, [
        "ATTA1",
        "ATTA2",
        "ATTB1",
        "URLATTCH",
        "TRASHED",
        "ATTOTHER",
        "MISSING",
      ]),
    ).toEqual(["URLATTCH"]);
  });

  it("reads the stored size on a copy that keeps sizes, and null where it has no size", () => {
    synced(101, MD5, 1700000000000);
    synced(201, MD5, 1700000000001);
    sqlite.exec(`
      create table replicaFileSizes (itemID integer primary key, size integer not null);
      insert into replicaFileSizes (itemID, size) values (101, 123456);
    `);
    const replica = connectClient(sqlite);
    expect(getAttachmentFile(replica, USER_LIBRARY_ID, "ATTA1")).toEqual({
      md5: MD5,
      mtime: 1700000000000,
      size: 123456,
    });
    expect(
      getAttachmentFile(replica, USER_LIBRARY_ID, "ATTB1")?.size,
    ).toBeNull();
  });
});

describe("getAttachmentPathPage", () => {
  it("pairs every live attachment that names a file with its parent Item's Indexed Key, and a standalone one with null", () => {
    sqlite.exec(`
      insert into libraries (libraryID, type) values (2, 'group');
      insert into groups (groupID, libraryID, name)
        values (4200309, 2, 'Shared Reading');

      insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
        values (500, 2, '2024-01-11 00:00:00', '2024-01-11 00:00:00', 1, 'STANDALN');

      insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
        values (500, null, 0, 'application/pdf', 'storage:loose.pdf');
    `);

    expect(
      getAttachmentPathPage(db, { afterItemID: 0, limit: 100 }).map(
        (attachment) => [
          attachment.indexedKey,
          attachment.parentIndexedKey,
          attachment.path,
        ],
      ),
    ).toEqual([
      ["ATTA1", "PARA", "storage:paper.pdf"],
      ["ATTA2", "PARA", "/abs/path/book.epub"],
      ["ATTB1", "PARB", null],
      ["ATTOTHERg4200309", "PAROTHERg4200309", "storage:other-lib.pdf"],
      ["STANDALN", null, "storage:loose.pdf"],
    ]);
  });

  it("reads the live attachments after a cursor in item order, a page at a time", () => {
    sqlite.exec(`
      insert into libraries (libraryID, type) values (2, 'group');
      insert into groups (groupID, libraryID, name)
        values (4200309, 2, 'Shared Reading');
    `);
    const first = getAttachmentPathPage(db, { afterItemID: 0, limit: 2 });
    const second = getAttachmentPathPage(db, {
      afterItemID: first.at(-1)!.itemID,
      limit: 2,
    });
    const rest = getAttachmentPathPage(db, {
      afterItemID: second.at(-1)!.itemID,
      limit: 2,
    });

    expect(
      [first, second, rest].map((page) =>
        page.map((attachment) => [
          attachment.itemID,
          attachment.indexedKey,
          attachment.parentIndexedKey,
        ]),
      ),
    ).toEqual([
      [
        [101, "ATTA1", "PARA"],
        [102, "ATTA2", "PARA"],
      ],
      [
        [201, "ATTB1", "PARB"],
        [301, "ATTOTHERg4200309", "PAROTHERg4200309"],
      ],
      [],
    ]);
  });
});

function seed(sqlite: DatabaseSync): void {
  createFixtureSchema(sqlite);
  sqlite.exec(`
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
      values
        (100, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'PARA'),
        (200, 1, '2024-01-02 00:00:00', '2024-01-02 00:00:00', 1, 'PARB'),
        (101, 2, '2024-01-03 00:00:00', '2024-01-03 00:00:00', 1, 'ATTA1'),
        (102, 2, '2024-01-04 00:00:00', '2024-01-04 00:00:00', 1, 'ATTA2'),
        (103, 2, '2024-01-05 00:00:00', '2024-01-05 00:00:00', 1, 'TRASHED'),
        (201, 2, '2024-01-06 00:00:00', '2024-01-06 00:00:00', 1, 'ATTB1'),
        (300, 1, '2024-01-07 00:00:00', '2024-01-07 00:00:00', 2, 'PAROTHER'),
        (301, 2, '2024-01-08 00:00:00', '2024-01-08 00:00:00', 2, 'ATTOTHER'),
        (400, 1, '2024-01-09 00:00:00', '2024-01-09 00:00:00', 1, 'PARURL'),
        (401, 2, '2024-01-10 00:00:00', '2024-01-10 00:00:00', 1, 'URLATTCH');

    insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
      values
        (101, 100, 0, 'application/pdf', 'storage:paper.pdf'),
        (102, 100, 2, 'application/epub+zip', '/abs/path/book.epub'),
        (103, 100, 0, 'application/pdf', 'storage:trashed.pdf'),
        (201, 200, 1, 'text/html', null),
        (301, 300, 0, 'application/pdf', 'storage:other-lib.pdf'),
        (401, 400, 3, 'text/html', null);

    insert into fieldsCombined (fieldID, fieldName)
      values (1, 'url');

    insert into itemDataValues (valueID, value)
      values (1, 'https://example.com/article');

    insert into itemData (itemID, fieldID, valueID)
      values (401, 1, 1);

    insert into deletedItems (itemID, dateDeleted)
      values (103, '2024-01-05 00:00:01');
  `);
}
