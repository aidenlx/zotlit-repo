import type { ZoteroDatabase } from "#client/database.ts";
import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { Effect } from "effect";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import { loadSqliteWasm } from "@zotlit/drizzle-sqlite-wasm";

import {
  ItemQueryDatabase,
  readCandidateSet,
  readTextSweepWindow,
  readCollectionPaths,
  readFieldVocabulary,
  readLibraryRowCount,
} from "./index.ts";

import { openWasmClient } from "#client/wasm.ts";
import { connectClient } from "#desktop/node-client.ts";
import { relations } from "#drizzle/relations.ts";
import {
  openNodeReplica,
  openParityPair,
} from "#replica/__fixtures__/parity.ts";
import { findLibraryID } from "#replica/index.ts";

function runOk<A, E>(
  scenario: ScenarioDatabase<NodeDatabaseClient>,
  effect: Effect.Effect<A, E, ItemQueryDatabase>,
): A {
  const exit = Effect.runSyncExit(
    Effect.provideService(effect, ItemQueryDatabase, { client: scenario.db }),
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  return exit.value;
}

const { personal, group } = SCENARIO_LIBRARIES;

it("rejects a 60,000-character LIKE pattern on the real database", () => {
  using scenario = openScenarioDatabase(connectClient);
  expect(() =>
    scenario.sqlite.prepare("select 'value' LIKE ?").get("a".repeat(60_000)),
  ).toThrow("LIKE or GLOB pattern too complex");
});

function keysOf(
  scenario: ScenarioDatabase<NodeDatabaseClient>,
  itemIDs: readonly number[],
): string[] {
  const key = scenario.sqlite.prepare("select key from items where itemID = ?");
  return itemIDs
    .map((itemID) => (key.get(itemID) as { key: string }).key)
    .toSorted();
}

describe("readLibraryRowCount", () => {
  it("counts every `items` row of one Library: top-level, child, and trashed", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(runOk(scenario, readLibraryRowCount(personal.libraryID))).toBe(15);
    expect(runOk(scenario, readLibraryRowCount(group.libraryID))).toBe(3);
  });

  it("gives zero for a Library without Items", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(runOk(scenario, readLibraryRowCount(987))).toBe(0);
  });
});

describe("readCandidateSet", () => {
  const candidates =
    (scenario: ScenarioDatabase<NodeDatabaseClient>) =>
    (
      library: { libraryID: number },
      leaf: Parameters<typeof readCandidateSet>[0]["leaf"],
      limit = 100,
    ) =>
      keysOf(
        scenario,
        runOk(
          scenario,
          readCandidateSet({ libraryID: library.libraryID, leaf, limit }),
        ),
      );

  it("gives the Items of the Target Library that carry a Tag, trashed Items included", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(
      candidates(scenario)(personal, { kind: "tag", value: "to-read" }),
    ).toEqual(["ART2FULL", "BK2MNTH2", "TRS2SHED"]);
    expect(
      candidates(scenario)(group, { kind: "tag", value: "to-read" }),
    ).toEqual(["ART2FULL"]);
    expect(
      candidates(scenario)(personal, { kind: "tag", value: "group-only" }),
    ).toEqual([]);
  });

  it("gives the Item IDs of the Target Library, not those of the other Library", () => {
    using scenario = openScenarioDatabase(connectClient);
    const ids = (library: { libraryID: number }) =>
      runOk(
        scenario,
        readCandidateSet({
          libraryID: library.libraryID,
          leaf: { kind: "tag", value: "to-read" },
          limit: 100,
        }),
      );

    expect(ids(personal)).not.toEqual(expect.arrayContaining(ids(group)));
  });

  it("matches a Tag by its exact name", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(
      candidates(scenario)(personal, { kind: "tag", value: "To-Read" }),
    ).toEqual(["ART2FULL"]);
    expect(
      candidates(scenario)(personal, { kind: "tag", value: "TO-READ" }),
    ).toEqual([]);
    expect(
      candidates(scenario)(personal, { kind: "tag", value: "to-rea_" }),
    ).toEqual([]);
  });

  it("gives the Item that has a Zotero Key inside the Target Library", () => {
    using scenario = openScenarioDatabase(connectClient);
    const [personalID] = runOk(
      scenario,
      readCandidateSet({
        libraryID: personal.libraryID,
        leaf: { kind: "key", key: "ART2FULL" },
        limit: 100,
      }),
    );
    const [groupID] = runOk(
      scenario,
      readCandidateSet({
        libraryID: group.libraryID,
        leaf: { kind: "key", key: "ART2FULL" },
        limit: 100,
      }),
    );

    expect(personalID).toEqual(expect.any(Number));
    expect(groupID).toEqual(expect.any(Number));
    expect(personalID).not.toBe(groupID);
    expect(
      candidates(scenario)(personal, { kind: "key", key: "GRP2BK22" }),
    ).toEqual([]);
    expect(
      candidates(scenario)(personal, { kind: "key", key: "PDF2LIVE" }),
    ).toEqual(["PDF2LIVE"]);
  });

  it("reads a bounded set of keys inside one Target Library", () => {
    using scenario = openScenarioDatabase(connectClient);
    const leaf = {
      kind: "keys" as const,
      keys: ["ART2FULL", "ART2FULL", "GRP2BK22", "NOSUCHKY"],
    };
    expect(candidates(scenario)(personal, leaf)).toEqual(["ART2FULL"]);
    expect(candidates(scenario)(group, leaf)).toEqual(["ART2FULL", "GRP2BK22"]);
    expect(candidates(scenario)(group, leaf, 1)).toHaveLength(1);
    expect(candidates(scenario)(personal, { kind: "keys", keys: [] })).toEqual(
      [],
    );
  });

  it("reads at most `limit` Item IDs", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(
      candidates(scenario)(personal, { kind: "tag", value: "to-read" }, 2),
    ).toHaveLength(2);
    expect(
      candidates(scenario)(personal, { kind: "tag", value: "to-read" }, 3),
    ).toEqual(["ART2FULL", "BK2MNTH2", "TRS2SHED"]);
  });
});

describe("readCandidateSet for a field value", () => {
  const fieldCandidates =
    (scenario: ScenarioDatabase<NodeDatabaseClient>) =>
    (
      library: { libraryID: number },
      [name, value]: readonly [name: string, value: string],
      limit = 100,
    ) =>
      keysOf(
        scenario,
        runOk(
          scenario,
          Effect.flatMap(readFieldVocabulary, (vocabulary) =>
            readCandidateSet({
              libraryID: library.libraryID,
              leaf: {
                kind: "field",
                fieldIDs: vocabulary.fieldIDsOf(name),
                value,
              },
              limit,
            }),
          ),
        ),
      );

  it("gives the Items that store the value as text and as a number", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(fieldCandidates(scenario)(personal, ["volume", "12"])).toEqual([
      "ART2FULL",
      "TIE2AAAA",
      "TIE2BBBB",
    ]);
    expect(fieldCandidates(scenario)(personal, ["volume", "12.0"])).toEqual([]);
    expect(fieldCandidates(scenario)(personal, ["volume", "012"])).toEqual([]);
    expect(fieldCandidates(scenario)(personal, ["volume", "1"])).toEqual([]);
  });

  it("covers every field ID of the field's aliases", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(
      fieldCandidates(scenario)(personal, [
        "publicationTitle",
        "Handbook of Methods",
      ]),
    ).toEqual(["CHP2YEAR"]);
    expect(
      fieldCandidates(scenario)(personal, [
        "publicationTitle",
        "Proceedings of Testing",
      ]),
    ).toEqual(["CNF2TEXT"]);
    expect(
      fieldCandidates(scenario)(personal, ["publisher", "Lab Institute"]),
    ).toEqual(["RPT2NDTE"]);
    expect(
      fieldCandidates(scenario)(personal, [
        "publicationTitle",
        "Type-Specific Host",
      ]),
    ).toEqual(["ALS2CNFL"]);
    expect(
      fieldCandidates(scenario)(personal, [
        "publicationTitle",
        "Base Field Host",
      ]),
    ).toEqual(["ALS2CNFL"]);
  });

  it("reads only the fields of the name and its aliases, not custom fields", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(
      fieldCandidates(scenario)(personal, ["title", "Custom Title Value"]),
    ).toEqual([]);
    expect(
      fieldCandidates(scenario)(personal, ["publicationTitle", "Custom Host"]),
    ).toEqual([]);
    expect(
      fieldCandidates(scenario)(personal, ["title", "Journal of Testing"]),
    ).toEqual([]);
  });

  it("matches the exact value inside the Target Library, trashed Items included", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(
      fieldCandidates(scenario)(personal, ["title", "Same Title"]),
    ).toEqual(["TIE2AAAA", "TIE2BBBB"]);
    expect(
      fieldCandidates(scenario)(personal, ["title", "same title"]),
    ).toEqual([]);
    expect(
      fieldCandidates(scenario)(personal, ["title", "Same Titl_"]),
    ).toEqual([]);
    expect(
      fieldCandidates(scenario)(personal, ["title", "Trashed Article"]),
    ).toEqual(["TRS2SHED"]);
    expect(
      fieldCandidates(scenario)(personal, ["publisher", "Group Press"]),
    ).toEqual([]);
    expect(
      fieldCandidates(scenario)(group, ["publisher", "Group Press"]),
    ).toEqual(["GRP2BK22"]);
  });

  it("gives each Item once and reads at most `limit` Item IDs", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(
      fieldCandidates(scenario)(personal, ["volume", "12"], 2),
    ).toHaveLength(2);
    expect(
      fieldCandidates(scenario)(personal, ["volume", "12"], 3),
    ).toHaveLength(3);
  });
});

describe.each(["node:sqlite", "sqlite-wasm"] as const)(
  "readCandidateSet for a field value stored as text, INTEGER and REAL, on %s",
  (engine) => {
    const driverRequire = createRequire(
      createRequire(import.meta.url).resolve("@zotlit/drizzle-sqlite-wasm"),
    );
    const sqliteWasm = loadSqliteWasm({
      wasm: readFileSync(
        driverRequire.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"),
      ),
      storage: "memory",
    });
    let files = 0;
    const openWasm = async () =>
      openWasmClient(await sqliteWasm, { file: `/typed-${++files}.sqlite` });

    const sources = {
      "the Zotero database": async () => {
        const scenario = openScenarioDatabase(connectClient);
        if (engine === "node:sqlite")
          return {
            db: scenario.db as ZoteroDatabase,
            close: () => scenario.close(),
          };
        const client = await openWasm();
        client.import(scenario.sqlite.serialize());
        scenario.close();
        return { db: client.db as ZoteroDatabase, close: () => client.close() };
      },
      "the Web Library Replica": async () => {
        const wasm = engine === "sqlite-wasm" ? await openWasm() : undefined;
        const pair = openParityPair({
          openReplica: wasm
            ? () => ({ db: wasm.db, close: () => wasm.close() })
            : openNodeReplica,
        });
        return { db: pair.replica.db, close: () => pair[Symbol.dispose]() };
      },
    };

    function storeVolumes(db: ZoteroDatabase, numeric: "integer" | "real") {
      const libraryID = findLibraryID(db, { type: "user" })!;
      db.run(sql`insert or ignore into itemDataValues (value) values ('12')`);
      db.run(
        sql`update itemData set valueID = (select valueID from itemDataValues where value = '12')
          where valueID in (select valueID from itemDataValues where value = 12)`,
      );
      db.run(sql`delete from itemDataValues where value = 12`);
      db.run(
        sql`insert into itemDataValues (value) values (cast(12 as ${sql.raw(numeric)}))`,
      );
      db.run(
        sql`update itemData set valueID = (select valueID from itemDataValues where value = 12)
          where valueID = (select valueID from itemDataValues where value = '12')
          and itemID = (select itemID from items where key = 'ART2FULL' and libraryID = ${libraryID})`,
      );
      return libraryID;
    }

    const storedClasses = (db: ZoteroDatabase, libraryID: number) =>
      db.all<{ key: string; type: string }>(
        sql`select items.key, typeof(itemDataValues.value) as type
          from itemData join itemDataValues using (valueID) join items using (itemID)
          where items.libraryID = ${libraryID}
          and itemData.fieldID = (select fieldID from fieldsCombined where fieldName = 'volume')
          order by items.key`,
      );

    const seek = (db: ZoteroDatabase, libraryID: number, value: string) =>
      Effect.runSync(
        Effect.provideService(
          Effect.flatMap(readFieldVocabulary, (vocabulary) =>
            readCandidateSet({
              libraryID,
              leaf: {
                kind: "field",
                fieldIDs: vocabulary.fieldIDsOf("volume"),
                value,
              },
              limit: 100,
            }),
          ),
          ItemQueryDatabase,
          { client: db },
        ),
      ).map(
        (itemID) =>
          db.get<{ key: string }>(
            sql`select key from items where itemID = ${itemID}`,
          )!.key,
      );

    describe.each(Object.entries(sources))("in %s", (_, open) => {
      it.each(["integer", "real"] as const)(
        "gives the Items whose value is the text 12 or the %s 12",
        async (numeric) => {
          const { db, close } = await open();
          try {
            const libraryID = storeVolumes(db, numeric);
            expect(storedClasses(db, libraryID)).toEqual([
              { key: "ART2FULL", type: numeric },
              { key: "TIE2AAAA", type: "text" },
              { key: "TIE2BBBB", type: "text" },
            ]);
            expect(seek(db, libraryID, "12").toSorted()).toEqual([
              "ART2FULL",
              "TIE2AAAA",
              "TIE2BBBB",
            ]);
            expect(seek(db, libraryID, "12.0")).toEqual([]);
            expect(seek(db, libraryID, "012")).toEqual([]);
          } finally {
            close();
          }
        },
      );
    });
  },
);

it("seeks each form of a field value on the unique value index of the Zotero database", () => {
  using scenario = openScenarioDatabase(connectClient);
  const queries: { sql: string; params: unknown[] }[] = [];
  scenario.db = drizzle({
    client: scenario.sqlite,
    relations,
    logger: {
      logQuery(sql, params) {
        queries.push({ sql, params });
      },
    },
  });
  const vocabulary = runOk(scenario, readFieldVocabulary);
  runOk(
    scenario,
    readCandidateSet({
      libraryID: personal.libraryID,
      leaf: {
        kind: "field",
        fieldIDs: vocabulary.fieldIDsOf("volume"),
        value: "12",
      },
      limit: 100,
    }),
  );
  const query = queries.at(-1)!;
  const details = scenario.sqlite
    .prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
    .all(...(query.params as (string | number | bigint | null)[]))
    .map((row) => String(row.detail));
  const unique = scenario.sqlite
    .prepare("PRAGMA index_list(itemDataValues)")
    .all()
    .find((row) => row.origin === "u")!;
  expect(details.slice(0, 7)).toEqual([
    "MULTI-INDEX OR",
    "INDEX 1",
    `SEARCH itemDataValues USING COVERING INDEX ${String(unique.name)} (value=?)`,
    "INDEX 2",
    `SEARCH itemDataValues USING COVERING INDEX ${String(unique.name)} (value=?)`,
    "INDEX 3",
    `SEARCH itemDataValues USING COVERING INDEX ${String(unique.name)} (value=?)`,
  ]);
});

describe("readCandidateSet for Collections", () => {
  const collectionIDs = (
    scenario: ScenarioDatabase<NodeDatabaseClient>,
    library: { libraryID: number },
    test: (path: string) => boolean,
  ) =>
    [...runOk(scenario, readCollectionPaths(library))]
      .filter(([, path]) => test(path.join("/")))
      .map(([collectionID]) => collectionID);

  const collectionCandidates =
    (scenario: ScenarioDatabase<NodeDatabaseClient>) =>
    (library: { libraryID: number }, ids: readonly number[], limit = 100) =>
      keysOf(
        scenario,
        runOk(
          scenario,
          readCandidateSet({
            libraryID: library.libraryID,
            leaf: { kind: "collection", collectionIDs: ids },
            limit,
          }),
        ),
      );

  it("gives the Items filed directly in the Collections, trashed Items included", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(
      collectionCandidates(scenario)(
        personal,
        collectionIDs(scenario, personal, (path) => path === "Thesis/Methods"),
      ),
    ).toEqual(["ART2FULL", "CHP2YEAR", "TRS2SHED"]);
    expect(
      collectionCandidates(scenario)(
        personal,
        collectionIDs(scenario, personal, (path) => path === "Thesis"),
      ),
    ).toEqual(["CHP2YEAR"]);
    expect(collectionCandidates(scenario)(personal, [])).toEqual([]);
  });

  it("gives separate sets for two Collections with the same name", () => {
    using scenario = openScenarioDatabase(connectClient);
    expect(
      collectionCandidates(scenario)(
        personal,
        collectionIDs(
          scenario,
          personal,
          (path) => path === "Teaching/Methods",
        ),
      ),
    ).toEqual(["BK2MNTH2"]);
    expect(
      collectionCandidates(scenario)(
        group,
        collectionIDs(scenario, group, (path) => path === "Methods"),
      ),
    ).toEqual(["GRP2BK22"]);
  });

  it("gives each Item once, inside the Target Library, at most `limit` of them", () => {
    using scenario = openScenarioDatabase(connectClient);
    const thesis = collectionIDs(scenario, personal, (path) =>
      path.startsWith("Thesis"),
    );

    expect(collectionCandidates(scenario)(personal, thesis)).toEqual([
      "ART2FULL",
      "CHP2YEAR",
      "TRS2SHED",
    ]);
    expect(collectionCandidates(scenario)(personal, thesis, 2)).toHaveLength(2);
    expect(
      collectionCandidates(scenario)(
        group,
        collectionIDs(scenario, personal, (path) => path === "Thesis/Methods"),
      ),
    ).toEqual([]);
  });
});

it("reads a text window on the itemData primary key without a temporary B-tree", () => {
  using scenario = openScenarioDatabase(connectClient);
  const queries: { sql: string; params: unknown[] }[] = [];
  scenario.db = drizzle({
    client: scenario.sqlite,
    relations,
    logger: {
      logQuery(sql, params) {
        queries.push({ sql, params });
      },
    },
  });
  const vocabulary = runOk(scenario, readFieldVocabulary);
  const ids = runOk(
    scenario,
    readTextSweepWindow({
      libraryID: personal.libraryID,
      leaf: {
        kind: "text-sweep",
        fieldIDs: vocabulary.fieldIDsOf("title"),
        pattern: "%exact%",
      },
      afterItemID: 0,
      limit: 100,
    }),
  );
  expect(keysOf(scenario, ids)).toEqual(["ART2FULL"]);
  const query = queries.at(-1)!;
  const details = scenario.sqlite
    .prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
    .all(...(query.params as (string | number)[]))
    .map((row) => String(row.detail));
  expect(details.join("\n")).not.toContain("TEMP B-TREE");
  const primary = scenario.sqlite
    .prepare("PRAGMA index_list(itemData)")
    .all()
    .find((row) => row.origin === "pk")!;
  expect(details[0]).toBe(
    `SEARCH itemData USING INDEX ${String(primary.name)} (itemID>? AND itemID<?)`,
  );
  const tables = details.filter((detail) => detail.startsWith("SEARCH "));
  expect(tables[1]).toContain(
    "SEARCH itemDataValues USING INTEGER PRIMARY KEY",
  );
  expect(tables[2]).toContain("SEARCH items USING INTEGER PRIMARY KEY");
});
