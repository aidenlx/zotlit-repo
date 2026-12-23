import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { openPristineDatabase } from "@zotlit/db-testing/scenario";
import { stringMatching } from "@zotlit/shared/__fixtures__/matchers";

import { openNodeReplica } from "./__fixtures__/parity.ts";
import { createReplica, writeReplicaAccount } from "./create.ts";
import { REPLICA_SCHEMA_VERSIONS } from "./schema.ts";
import { replicaStamp } from "./stamp.ts";

import { connectClient } from "#desktop/node-client.ts";
import { checkDatabaseLayout } from "#item-query/layout.ts";
import { getZoteroDatabaseIdentity } from "#queries/account.ts";
import { getLibraries } from "#queries/libraries.ts";
import { getSchemaVersions } from "#queries/schema-version.ts";

function openReplica(seed = 7) {
  const { sqlite, db } = openNodeReplica();
  createReplica(db, {
    randomBytes: (length) => Uint8Array.from({ length }, (_, i) => i * seed),
  });
  return { sqlite, db };
}

describe("the replica layout", () => {
  it("has each table of the replica with the column names of the pristine Zotero database, less the search columns that no reader reads", () => {
    using pristine = openPristineDatabase();
    const { sqlite } = openReplica();
    const columns = (database: DatabaseSync, table: string) =>
      (
        database
          .prepare(`select name from pragma_table_info(?)`)
          .all(table) as {
          name: string;
        }[]
      ).map((row) => row.name);
    const tables = (
      sqlite
        .prepare(
          "select name from sqlite_schema where type = 'table' and name not like 'replica%' and name not like 'sqlite%' order by name",
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
    expect(tables.length).toBeGreaterThan(20);
    const unread = new Set(["itemDataValues.valueNormalized"]);
    for (const table of tables)
      expect(columns(sqlite, table), table).toEqual(
        columns(pristine, table).filter(
          (column) => !unread.has(`${table}.${column}`),
        ),
      );
    const versions = pristine
      .prepare(
        "select schema, version from version where schema in ('userdata', 'compatibility') order by schema",
      )
      .all();
    expect(versions).toEqual([
      {
        schema: "compatibility",
        version: REPLICA_SCHEMA_VERSIONS.compatibility,
      },
      { schema: "userdata", version: REPLICA_SCHEMA_VERSIONS.userdata },
    ]);
  });

  it("gives an empty replica that the layout check of the readers accepts", () => {
    const { db } = openReplica();
    expect(() => checkDatabaseLayout(db)).not.toThrow();
    expect(getSchemaVersions(db)).toMatchObject({
      userdata: 131,
      compatibility: 9,
    });
    expect(getLibraries(db)).toEqual([
      expect.objectContaining({ libraryID: 1, type: "user", groupID: null }),
    ]);
  });

  it("has a stable database identity that differs from each Zotero file", () => {
    const { db } = openReplica();
    writeReplicaAccount(db, { userID: 7654321, username: "reader" });
    const identity = getZoteroDatabaseIdentity(db);
    expect(identity).toEqual({
      userID: 7654321,
      localUserKey: stringMatching(/^replica-[0-9a-z]{16}$/),
      serverID: null,
    });
    writeReplicaAccount(db, { userID: 7654321, username: "renamed" });
    expect(getZoteroDatabaseIdentity(db)).toEqual(identity);
    using pristine = openPristineDatabase();
    const zoteroKey = getZoteroDatabaseIdentity(
      connectClient(pristine),
    ).localUserKey;
    expect(zoteroKey).toMatch(/^[0-9A-Za-z]{8}$/);
    expect(identity.localUserKey).not.toBe(zoteroKey);
    expect(getZoteroDatabaseIdentity(openReplica(11).db).localUserKey).not.toBe(
      identity.localUserKey,
    );
  });

  it("has the vocabulary rows and IDs that Zotero gives a new database", () => {
    const { sqlite } = openReplica();
    using pristine = openPristineDatabase();
    const queries = [
      "select itemTypeID, typeName, display, custom from itemTypesCombined order by itemTypeID",
      "select itemTypeID, typeName, display from itemTypes order by itemTypeID",
      "select fieldID, fieldName, label, custom from fieldsCombined order by fieldID",
      "select creatorTypeID, creatorType from creatorTypes order by creatorTypeID",
      "select itemTypeID, creatorTypeID, primaryField from itemTypeCreatorTypes order by 1, 2",
      "select itemTypeID, baseFieldID, fieldID from baseFieldMappingsCombined order by 1, 2, 3",
      "select charsetID, charset from charsets order by charsetID",
    ];
    for (const query of queries) {
      const replica = sqlite.prepare(query).all();
      expect(replica.length, query).toBeGreaterThan(30);
      expect(replica, query).toEqual(pristine.prepare(query).all());
    }
  });
});

describe("the replica stamp", () => {
  it("names the layout, the page size and the presence of the full-text tables of a file in a positive header number", () => {
    const shape = { pageSize: 4096, fullText: true };
    const stamps = [
      replicaStamp(shape),
      replicaStamp({ ...shape, pageSize: 8192 }),
      replicaStamp({ ...shape, fullText: false }),
    ];
    expect(new Set(stamps).size).toBe(stamps.length);
    expect(replicaStamp(shape)).toBe(stamps[0]);
    for (const stamp of stamps) {
      expect(Number.isInteger(stamp)).toBe(true);
      expect(stamp).toBeGreaterThan(0);
      expect(stamp).toBeLessThan(2 ** 30);
    }
  });

  it.each([
    ["no full-text tables", false, 559_794_320],
    ["the full-text tables", true, 738_229_594],
  ])(
    "gives a file with %s a stamp that no search index version and no tokenizer version changes",
    (_, fullText, stamp) => {
      expect(replicaStamp({ pageSize: 4096, fullText })).toBe(stamp);
    },
  );
});
