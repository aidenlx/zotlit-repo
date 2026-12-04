import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import { drizzle } from "drizzle-orm/node-sqlite";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";

import {
  getSchemaVersions,
  SUPPORTED_SCHEMA_VERSIONS,
} from "./schema-version.ts";

import { relations } from "#drizzle/relations.ts";

const { userdata, compatibility } = SUPPORTED_SCHEMA_VERSIONS;

function withVersions(
  rows: Record<string, number>,
  test: (db: NodeDatabaseClient) => void,
): void {
  using sqlite = new DatabaseSync(":memory:");
  createFixtureSchema(sqlite);
  for (const [schema, version] of Object.entries(rows)) {
    sqlite
      .prepare("insert into version (schema, version) values (?, ?)")
      .run(schema, version);
  }
  test(drizzle({ client: sqlite, relations }));
}

describe("getSchemaVersions", () => {
  it.each([
    ["lowest", { userdata: userdata.min, compatibility: compatibility.min }],
    ["highest", { userdata: userdata.max, compatibility: compatibility.max }],
  ])("supports the %s versions of the range", (_bound, rows) => {
    withVersions(rows, (db) => {
      expect(getSchemaVersions(db)).toEqual({ ...rows, supported: true });
    });
  });

  it.each([
    [
      "a userdata version below",
      { userdata: userdata.min - 1, compatibility: compatibility.min },
    ],
    [
      "a userdata version above",
      { userdata: userdata.max + 1, compatibility: compatibility.max },
    ],
    [
      "a compatibility version above",
      { userdata: userdata.max, compatibility: compatibility.max + 1 },
    ],
  ])("does not support %s the range", (_case, rows) => {
    withVersions(rows, (db) => {
      expect(getSchemaVersions(db)).toEqual({ ...rows, supported: false });
    });
  });

  it("does not support a database with no version rows", () => {
    withVersions({}, (db) => {
      expect(getSchemaVersions(db)).toEqual({
        userdata: null,
        compatibility: null,
        supported: false,
      });
    });
  });
});
