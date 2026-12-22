import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import type { Item } from "#queries/items.ts";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_ITEMS,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type {
  ScenarioDatabase,
  ScenarioItemName,
} from "@zotlit/db-testing/scenario";

import { readLibraryItems } from "#__fixtures__/library-reads.ts";
import { connectClient } from "#desktop/node-client.ts";
import { getItemsByKey } from "#queries/items.ts";
import { getSchemaVersions } from "#queries/schema-version.ts";

describe("openScenarioDatabase", () => {
  it("opens an in-memory copy of the pristine Zotero 10 database", () => {
    using scenario = openScenarioDatabase(connectClient);

    expect(scenario.path).toBe(":memory:");
    expect(getSchemaVersions(scenario.db)).toEqual({
      userdata: 131,
      compatibility: 9,
      supported: true,
    });
  });
});

describe("scenario seed", () => {
  const item = (
    scenario: ScenarioDatabase<NodeDatabaseClient>,
    name: ScenarioItemName,
  ): Item => {
    const { db } = scenario;
    const { key, library } = SCENARIO_ITEMS[name];
    const [found] = getItemsByKey(db, [key], {
      libraryID: SCENARIO_LIBRARIES[library].libraryID,
    });
    if (!found) throw new Error(`no live top-level Item ${name}`);
    return found;
  };
  const fieldOf = (found: Item, name: string): string | null => {
    const value: unknown = Reflect.get(found.fields, name);
    return typeof value === "string" ? value : null;
  };

  it("has tie-heavy Items that share title, date, and timestamps", () => {
    using scenario = openScenarioDatabase(connectClient);
    const tie = (name: ScenarioItemName) => {
      const found = item(scenario, name);
      const { dateAdded, dateModified } = found;
      return {
        title: fieldOf(found, "title"),
        date: fieldOf(found, "date"),
        dateAdded: dateAdded.toString(),
        dateModified: dateModified.toString(),
      };
    };

    const shared = {
      date: "2021-00-00 2021",
      dateAdded: "2021-01-01T00:00:00Z",
      dateModified: "2024-03-01T12:00:00Z",
    };
    expect(tie("tieFirst")).toEqual({ title: "Same Title", ...shared });
    expect(tie("tieSecond")).toEqual({ title: "Same Title", ...shared });
    expect(tie("tieUntitled")).toEqual({ title: null, ...shared });
  });

  it("stores one field value as an SQLite integer and an equal one as text", () => {
    using scenario = openScenarioDatabase(connectClient);
    const { sqlite } = scenario;
    const storage = (name: ScenarioItemName) =>
      sqlite
        .prepare(
          `select typeof(v.value) as type, v.value as value
             from items i
             join itemData d using (itemID)
             join fieldsCombined f using (fieldID)
             join itemDataValues v using (valueID)
            where i.key = ? and f.fieldName = 'volume'`,
        )
        .get(SCENARIO_ITEMS[name].key);

    expect(storage("tieFirst")).toEqual({ type: "integer", value: 12 });
    expect(storage("tieSecond")).toEqual({ type: "text", value: "12" });
  });
});

describe("openScenarioDatabase storage", () => {
  it("writes the copy into a temporary directory and removes it on close", () => {
    using scenario = openScenarioDatabase(connectClient, {
      storage: "temp-directory",
    });
    const { path } = scenario;

    expect(path).toMatch(/zotero\.sqlite$/);
    expect(existsSync(path)).toBe(true);
    expect(
      readLibraryItems(scenario.db, SCENARIO_LIBRARIES.personal.libraryID),
    ).toHaveLength(10);

    scenario.close();
    expect(existsSync(dirname(path))).toBe(false);
  });
});

describe("openScenarioDatabase lowest layout", () => {
  const columnsOf = (
    scenario: ScenarioDatabase<NodeDatabaseClient>,
    table: string,
  ) =>
    (
      scenario.sqlite.prepare(`pragma table_info("${table}")`).all() as {
        name: string;
      }[]
    ).map((c) => c.name);

  const added = [
    ["items", "clientVersion"],
    ["itemDataValues", "valueNormalized"],
    ["itemAnnotations", "textNormalized"],
    ["itemAnnotations", "commentNormalized"],
    ["tags", "nameNormalized"],
    ["creators", "firstNameNormalized"],
    ["creators", "lastNameNormalized"],
    ["collections", "clientVersion"],
    ["savedSearches", "clientVersion"],
    ["libraries", "clientVersion"],
  ] as const;

  it("drops the columns added after userdata 125 and reads as userdata 125", () => {
    using highest = openScenarioDatabase(connectClient);
    using scenario = openScenarioDatabase(connectClient, { layout: "lowest" });

    for (const [table, column] of added) {
      expect(columnsOf(highest, table)).toContain(column);
      expect(columnsOf(scenario, table)).not.toContain(column);
    }
    expect(columnsOf(scenario, "items")).toContain("clientDateModified");
    expect(getSchemaVersions(scenario.db)).toEqual({
      userdata: 125,
      compatibility: 7,
      supported: true,
    });
  });
});
