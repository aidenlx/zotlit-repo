import type { KindRecord } from "#__fixtures__/record-kinds.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";

import type { Item, ZoteroDatabase, ZoteroWriteDatabase } from "@zotlit/db";
import { getItemsByID, readDatabaseLayout } from "@zotlit/db";
import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import type { ScenarioLayout } from "@zotlit/db-testing/scenario";
import {
  writePendingSearchRecords,
  writeSearchRecords,
} from "@zotlit/db/__fixtures__/internals";
import { computeLastActivity } from "@zotlit/db/__fixtures__/library-reads";
import { connectClient } from "@zotlit/db/client/node";
import { parseItemDate } from "@zotlit/db/domain";
import {
  followLocalSearchIndex,
  writeLocalSearchStep,
} from "@zotlit/db/search";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { FIELD_ALIASES } from "@zotlit/zotero-types";

import { loadSearchTokenizer } from "./search-tokenizer.ts";

import { searchSource } from "#__fixtures__/full-text-search.ts";
import expected from "#__fixtures__/record-kinds.expected.json" with { type: "json" };
import {
  isKindRecord,
  openKindsDatabase,
  storedKindRecords,
  writeKindsReplica,
} from "#__fixtures__/record-kinds.ts";

const LIBRARY = hostLibrary();
const BATCH_ROWS = 37;
const INTEGER_TITLE = "ODDINT01";
const RECORD_STATEMENT = "insert into temp.searchRecords";
const root = mkdtempSync(join(tmpdir(), "zotlit-record-kinds-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const LAYOUTS = [
  ["Zotero 10", "highest"],
  ["Zotero 9", "lowest"],
] as const;

const READER_FIELDS = [
  "title",
  "venue",
  "year",
  "citationKey",
  "activity",
] as const;

const LOCAL_READER_EXCEPTIONS = [
  {
    key: "ODDBOTH2",
    field: "title",
    reason:
      "a raw row gives a journal article a case name, which a Zotero client does not store for that item type",
  },
  {
    key: "ODDINT01",
    field: "title",
    reason:
      "a raw row stores the title as an integer, which the record keeps and the reader gives as text",
  },
] as const;

const OUT_OF_SCOPE = `select i.libraryID, i.key from items as i
  join itemTypesCombined as t on t.itemTypeID = i.itemTypeID
  join libraries as l on l.libraryID = i.libraryID
  where t.typeName in ('attachment', 'note', 'annotation')
    or l.type not in ('user', 'group')
    or i.itemID in (select itemID from deletedItems)`;

const placeOf = (record: { libraryID: number; key: string }) =>
  `${record.libraryID}/${record.key}`;

const baseValue = (item: Item, base: string): unknown => {
  const named = Object.entries(item.fields).filter(
    ([name, value]) =>
      name !== "itemType" &&
      value != null &&
      (FIELD_ALIASES[name] ?? name) === base,
  );
  return (named.find(([name]) => name !== base) ?? named[0])?.[1] ?? "";
};

const folding = (sqlite: DatabaseSync) => {
  const statement = sqlite.prepare("select zot_fold(?) as folded");
  return (value: unknown) =>
    String((statement.get(String(value)) as { folded: string }).folded);
};

function readerDifferences(
  fold: (value: unknown) => string,
  source: ZoteroDatabase,
  records: readonly KindRecord[],
) {
  const outOfScope = new Set(
    source
      .all<{ libraryID: number; key: string }>(OUT_OF_SCOPE)
      .map((row) => placeOf({ ...row, libraryID: Number(row.libraryID) })),
  );
  const items = getItemsByID(
    source,
    source
      .all<{ itemID: number }>("select itemID from items")
      .map((row) => Number(row.itemID)),
  ).filter((item) => !outOfScope.has(placeOf(item)));
  const recordAt = new Map(records.map((record) => [placeOf(record), record]));
  const activityOf = new Map(
    computeLastActivity(
      source,
      items.map((item) => item.itemID),
    ).map((item) => [item.itemID, item.lastActivity]),
  );
  const differences = items.flatMap((item) => {
    const record = recordAt.get(placeOf(item));
    if (record === undefined) return [{ key: item.key, field: "record" }];
    const reader = {
      title: baseValue(item, "title"),
      venue: [
        item.baseFields.publicationTitle,
        "court" in item.fields ? item.fields.court : null,
      ]
        .filter(Boolean)
        .join("; "),
      year:
        parseItemDate(baseValue(item, "date") as string)?.year?.toString() ??
        "",
      citationKey: fold(baseValue(item, "citationKey")),
      activity: activityOf.get(item.itemID),
    };
    return READER_FIELDS.filter((field) => record[field] !== reader[field]).map(
      (field) => ({ key: item.key, field }),
    );
  });
  return {
    differences,
    regular: items.length,
    leaked: records.filter((record) => outOfScope.has(placeOf(record))),
    outOfScope: [...outOfScope].map((place) => place.split("/")[1]!),
  };
}

function build(db: ZoteroWriteDatabase): KindRecord[] {
  while (db.transaction((tx) => writePendingSearchRecords(tx, BATCH_ROWS)) > 0);
  return storedKindRecords(db);
}

const recording = (sqlite: DatabaseSync, statements: string[]) =>
  connectClient(sqlite, ({ text: query }) => {
    if (query.startsWith(RECORD_STATEMENT)) statements.push(query);
  });

function replicaRecords(statements: string[] = []) {
  using database = openKindsDatabase("highest");
  using sqlite = writeKindsReplica(
    mkdtempSync(join(root, "replica-")),
    database.webApi,
    (opened) => loadSearchTokenizer(opened, LIBRARY!),
  );
  const db = recording(sqlite, statements);
  followLocalSearchIndex(db, searchSource(db));
  const records = build(db);
  return {
    records,
    plans: plansOf(sqlite, statements),
    reader: readerDifferences(folding(sqlite), db, records),
  };
}

function layoutOf(path: string) {
  using copy = new DatabaseSync(path, { readOnly: true });
  return readDatabaseLayout(connectClient(copy));
}

function localRecords(layout: ScenarioLayout, statements: string[] = []) {
  using database = openKindsDatabase(layout);
  return localIndexRecords(database.path, statements);
}

function localIndexRecords(path: string, statements: string[] = []) {
  using index = new DatabaseSync(
    join(mkdtempSync(join(root, "local-")), "search.sqlite"),
    { allowExtension: true },
  );
  loadSearchTokenizer(index, LIBRARY!);
  index.prepare("attach database ? as zotero").run(`file:${path}?mode=ro`);
  const db = recording(index, statements);
  followLocalSearchIndex(db, {
    tokenizerVersion: 1,
    directory: "zotero",
    file: "zotero",
    layout: layoutOf(path),
  });
  const records = build(db);
  using copy = new DatabaseSync(path, { readOnly: true });
  return {
    records,
    plans: plansOf(index, statements),
    reader: readerDifferences(folding(index), connectClient(copy), records),
  };
}

const plansOf = (sqlite: DatabaseSync, statements: readonly string[]) =>
  [...new Set(statements)].map((statement) =>
    sqlite
      .prepare(`explain query plan ${statement}`)
      .all()
      .map((row) => String(row.detail)),
  );

const temporaryTrees = (plan: readonly string[]) =>
  plan.filter(
    (detail) =>
      detail.includes("TEMP B-TREE") ||
      detail.includes("AUTOMATIC") ||
      detail.includes("LIST SUBQUERY") ||
      detail.startsWith("MATERIALIZE"),
  );

const itemScans = (plan: readonly string[]) =>
  plan.filter(
    (detail) =>
      detail === "SCAN i" ||
      detail.startsWith("SCAN i ") ||
      detail.startsWith("SCAN items"),
  );

describe.skipIf(LIBRARY === null)(
  `the search record of each kind of item${LIBRARY === null ? ` (skipped: no Search Tokenizer library for ${process.platform} ${process.arch})` : ""}`,
  () => {
    it("is the expected record of each item in the Web Library Replica, and the reader's title, venue, year and citation key of each regular item", () => {
      const { records, reader } = replicaRecords();
      expect(records.filter(isKindRecord)).toEqual(expected.replica);
      expect(reader.regular).toBe(records.length);
      expect(reader.outOfScope).not.toHaveLength(0);
      expect(reader.leaked).toEqual([]);
      expect(reader.differences).toEqual([]);
    });

    it.each(LAYOUTS)(
      "is the expected record of each item in a %s database with the stored type of an integer title, and the reader's title, venue, year and citation key of each regular item but the listed raw rows",
      (_, layout) => {
        const { records, reader } = localRecords(layout);
        expect(records.filter(isKindRecord)).toEqual(expected.local);
        expect(
          records.find((record) => record.key === INTEGER_TITLE)?.title,
        ).toBe(12_345);
        expect(reader.regular).toBe(records.length);
        expect(reader.outOfScope).toEqual(
          expect.arrayContaining(["ODDFEED1", "ODDPUBL1"]),
        );
        expect(reader.leaked).toEqual([]);
        expect(reader.differences).toEqual(
          LOCAL_READER_EXCEPTIONS.map(({ key, field }) => ({ key, field })),
        );
      },
    );

    it("takes the built-in field when a custom field has the name of a base field, as the reader does", () => {
      using scenario = openScenarioDatabase((sqlite) => sqlite, {
        storage: "temp-directory",
      });
      const { records, reader } = localIndexRecords(scenario.path);
      expect(reader.regular).toBe(records.length);
      expect(reader.leaked).toEqual([]);
      expect(reader.differences).toEqual([]);
    });
    it("reads each batch with at most one temporary b-tree and no scan of the items, on the replica and on an attached Zotero database", () => {
      for (const { plans } of [replicaRecords(), localRecords("highest")]) {
        expect(plans).toHaveLength(1);
        for (const plan of plans) {
          expect(temporaryTrees(plan).length).toBeLessThanOrEqual(1);
          expect(itemScans(plan)).toEqual([]);
        }
      }
    });

    it("writes the records of a replica file that a new connection opens again", () => {
      const directory = mkdtempSync(join(root, "reopened-"));
      using database = openKindsDatabase("highest");
      {
        using sqlite = writeKindsReplica(directory, database.webApi, (opened) =>
          loadSearchTokenizer(opened, LIBRARY!),
        );
        const db = connectClient(sqlite);
        followLocalSearchIndex(db, searchSource(db));
        build(db);
      }
      using sqlite = new DatabaseSync(join(directory, "replica.sqlite"), {
        allowExtension: true,
      });
      loadSearchTokenizer(sqlite, LIBRARY!);
      const db = connectClient(sqlite);
      const [first] = expected.replica;
      sqlite
        .prepare(
          `update itemDataValues set value = 'Reopened replica title'
            where valueID = (select d.valueID from itemData as d join items as i using (itemID)
              join itemDataValues as v using (valueID) where i.key = ? and v.value = ?)`,
        )
        .run(first!.key, first!.title);
      const { itemID } = sqlite
        .prepare("select itemID from items where key = ?")
        .get(first!.key) as { itemID: number };
      db.transaction((tx) => writeSearchRecords(tx, [Number(itemID)]));
      expect(
        storedKindRecords(db).find((record) => record.key === first!.key)
          ?.title,
      ).toBe("Reopened replica title");
    });

    it("renews the field names for a new copy of a local Zotero database", () => {
      using scenario = openScenarioDatabase((sqlite) => sqlite, {
        storage: "temp-directory",
      });
      using index = new DatabaseSync(
        join(mkdtempSync(join(root, "renewed-")), "search.sqlite"),
        { allowExtension: true },
      );
      loadSearchTokenizer(index, LIBRARY!);
      const refresh = () => {
        index
          .prepare("attach database ? as zotero")
          .run(`file:${scenario.path}?mode=ro`);
        const db = connectClient(index);
        const follow = followLocalSearchIndex(db, {
          tokenizerVersion: 1,
          directory: "zotero",
          file: "zotero",
          layout: layoutOf(scenario.path),
        });
        while (writeLocalSearchStep(db, follow, BATCH_ROWS) > 0);
        const records = storedKindRecords(db);
        index.exec("detach database zotero");
        return { follow, records };
      };
      refresh();
      scenario.sqlite.exec(`
        insert into baseFieldMappingsCombined (itemTypeID, baseFieldID, fieldID)
          select t.itemTypeID, b.fieldID, f.fieldID from itemTypesCombined as t, fieldsCombined as b, fieldsCombined as f
          where t.typeName = 'statute' and b.fieldName = 'publicationTitle' and f.fieldName = 'code';
        update libraries set clientVersion = clientVersion + 1 where libraryID = 1;
        insert into itemDataValues (value) values ('Renewed field code');
        insert into items (itemTypeID, libraryID, key, clientVersion)
          select itemTypeID, 1, 'KRENEW01', (select clientVersion from libraries where libraryID = 1)
          from itemTypesCombined where typeName = 'statute';
        insert into itemData (itemID, fieldID, valueID)
          select i.itemID, f.fieldID, v.valueID from items as i, fieldsCombined as f, itemDataValues as v
          where i.key = 'KRENEW01' and f.fieldName = 'code' and v.value = 'Renewed field code';`);
      const { follow, records } = refresh();
      expect(follow).toMatchObject({ _tag: "update", changes: 1 });
      expect(records.find((record) => record.key === "KRENEW01")?.venue).toBe(
        "Renewed field code",
      );
    });
  },
);
