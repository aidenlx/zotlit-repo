import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { closeBuild } from "@zotlit/db/__fixtures__/internals";
import { writePendingSearchRecords } from "@zotlit/db/__fixtures__/internals";
import {
  createReplica,
  drain,
  emptyReport,
  ReplicaWriter,
} from "@zotlit/db/replica";
import {
  createReplicaSearchTables,
  followLocalSearchIndex,
  finishReplicaSearchIndex,
  queueReplicaSearchRange,
  replicaItemIndexBuild,
  startReplicaItemIndexStep,
  writeLocalUnitStep,
  writePendingItemRecords,
  writeUnitStep,
} from "@zotlit/db/search";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import type {
  Creator as WebApiCreator,
  Item as WebApiItem,
  ItemData as WebApiItemData,
} from "@zotlit/zotero-api";

import { nodeReplicaDriver } from "./replica-driver-node.ts";

import { searchSource } from "#__fixtures__/full-text-search.ts";

const LIBRARY = hostLibrary();
const root = mkdtempSync(join(tmpdir(), "zotlit-replica-search-rows-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const person = (firstName: string, lastName: string): WebApiCreator => ({
  creatorType: "author",
  firstName,
  lastName,
});
const SHARED = [person("Ada", "Lovelace"), person("Grace", "Hopper")];

const child = (
  key: string,
  version: number,
  data: Partial<WebApiItemData>,
): WebApiItem =>
  Object.assign({} satisfies Partial<WebApiItem> as WebApiItem, {
    key,
    version,
    library: { type: "user", id: 7, name: "user" },
    data: { key, version, ...data },
  });

const item = (
  key: string,
  version: number,
  data: Partial<WebApiItemData>,
): WebApiItem =>
  child(key, version, {
    itemType: "journalArticle",
    title: `Search row ${key}`,
    ...data,
  });

const pdf = (key: string, parentItem?: string) =>
  child(key, 1, {
    itemType: "attachment",
    ...(parentItem !== undefined && { parentItem }),
    linkMode: "imported_file",
    contentType: "application/pdf",
    filename: `${key}.pdf`,
  });

const annotation = (
  key: string,
  version: number,
  data: Partial<WebApiItemData>,
) =>
  child(key, version, {
    itemType: "annotation",
    annotationType: "highlight",
    annotationColor: "#ffd400",
    annotationSortIndex: "00000|000000|00000",
    annotationPosition: '{"pageIndex":0,"rects":[[0,0,1,1]]}',
    ...data,
  });

const WAVE = [
  item("NOCREAT1", 1, { creators: [] }),
  item("ONECREAT", 1, { creators: [person("Ada", "Lovelace")] }),
  item("TRASHED1", 1, { creators: [person("Kept", "Out")], deleted: 1 }),
  item("MANYCRE1", 1, {
    language: "ja",
    creators: [
      person("太郎", "山田"),
      { creatorType: "author", name: "World Health Organization" },
      person("Jean-Paul", "Sartre"),
    ],
  }),
  item("NOTE0001", 1, { itemType: "note", parentItem: "ONECREAT" }),
  item("ONENAME1", 1, {
    creators: [{ creatorType: "editor", name: "Royal Society" }],
  }),
  item("SAMELST1", 1, { creators: SHARED }),
  item("SAMELST2", 1, { creators: SHARED }),
];

const note = (key: string, version: number, data: Partial<WebApiItemData>) =>
  child(key, version, { itemType: "note", ...data });

const UNIT_WAVE = [
  item("PAPER001", 1, {
    abstractNote: "Ledgers of river towns and 研究方法の歴史",
  }),
  item("PAPER002", 1, { abstractNote: "" }),
  item("TRASHED2", 1, { abstractNote: "Hidden abstract", deleted: 1 }),
  pdf("ATTACH01", "PAPER001"),
  pdf("ATTACH02", "PAPER001"),
  pdf("STANDALN"),
  annotation("ANNOT001", 1, {
    parentItem: "ATTACH01",
    annotationText: "Marked passage",
    annotationComment: "Bright idea about harbours",
  }),
  annotation("ANNOT002", 1, {
    parentItem: "ATTACH01",
    annotationType: "note",
    annotationComment: "Lonely remark",
  }),
  annotation("ANNOT003", 1, {
    parentItem: "ATTACH01",
    annotationText: "",
    annotationComment: "",
  }),
  annotation("ANNOT004", 1, {
    parentItem: "ATTACH01",
    annotationText: "Trashed passage",
    deleted: 1,
  }),
  annotation("ANNOT005", 1, {
    parentItem: "STANDALN",
    annotationText: "Passage of a standalone file",
  }),
  annotation("ANNOT006", 1, {
    parentItem: "ATTACH02",
    annotationText: "Passage of a moved file",
  }),
  note("NOTE0001", 1, {
    parentItem: "PAPER001",
    note: '<div data-schema-version="9"><h1>Ledgers</h1><p>Tolls of the <a href="https://example.org/quay">harbour</a> &amp; its <b>wharves</b></p></div>',
  }),
  note("NOTE0002", 1, {
    parentItem: "PAPER001",
    note: "<p>Ledgers to trash</p>",
  }),
  note("NOTE0003", 1, {
    parentItem: "PAPER001",
    note: "<p>Ledgers to move</p>",
  }),
  note("NOTE0004", 1, {
    parentItem: "PAPER001",
    note: "<p>Ledgers to delete</p>",
  }),
  note("NOTE0005", 1, {
    parentItem: "TRASHED2",
    note: "<p>Ledgers of a trashed paper</p>",
  }),
  note("NOTE0006", 1, { note: "<p>Ledgers of a standalone note</p>" }),
  note("NOTE0007", 1, { parentItem: "PAPER001", note: "<p></p>" }),
  note("NOTE0008", 1, {
    parentItem: "PAPER001",
    note: "<p>Trashed ledgers</p>",
    deleted: 1,
  }),
  child("ATTACH03", 1, {
    itemType: "attachment",
    parentItem: "PAPER001",
    linkMode: "linked_url",
    url: "https://example.org/ledgers",
    note: "<p>Ledgers of an attachment</p>",
  }),
];

const UNIT_CHANGES = [
  annotation("ANNOT001", 2, {
    parentItem: "ATTACH01",
    annotationText: "Marked passage",
    annotationComment: "Edited thought on ledgers",
  }),
  annotation("ANNOT002", 2, {
    parentItem: "ATTACH01",
    annotationType: "note",
    annotationComment: "Lonely remark",
    deleted: 1,
  }),
  child("ATTACH02", 2, {
    itemType: "attachment",
    parentItem: "PAPER002",
    linkMode: "imported_file",
    contentType: "application/pdf",
    filename: "ATTACH02.pdf",
  }),
  item("PAPER002", 2, { abstractNote: "Harbour cities after the war" }),
  note("NOTE0001", 2, {
    parentItem: "PAPER001",
    note: "<p>Edited thought on <i>ledgers</i></p>",
  }),
  note("NOTE0002", 2, {
    parentItem: "PAPER001",
    note: "<p>Ledgers to trash</p>",
    deleted: 1,
  }),
  note("NOTE0003", 2, {
    parentItem: "PAPER002",
    note: "<p>Ledgers to move</p>",
  }),
  note("NOTE0009", 1, {
    parentItem: "PAPER002",
    note: "<p>Ledgers added later</p>",
  }),
];

const UNITS = `select u.kind, u.key, p.key as paper,
  (select group_concat(t.col || ':' || t.term, ' ' order by t.col, t."offset")
    from temp.unitTerms as t where t.doc = u.unitID) as terms
  from unitIndexUnits as u join items as p on p.itemID = u.parentItemID
  order by u.key, u.kind`;

function unitRows(db: ZoteroDatabase) {
  db.run(
    "create virtual table if not exists temp.unitTerms using fts5vocab(main, unitIndex, instance)",
  );
  return db.all<{ kind: string; key: string; paper: string; terms: string }>(
    UNITS,
  );
}

const matched = (db: ZoteroDatabase, query: string) =>
  db
    .all<{ key: string }>(
      `select u.key from unitIndex join unitIndexUnits as u on u.unitID = unitIndex.rowid
        where unitIndex match '${query}' order by u.key`,
    )
    .map((row) => row.key);

const searchRows = (db: ZoteroDatabase) =>
  db.all<Record<string, unknown>>(
    "select d.key, s.title, s.shortTitle, s.creators, s.venue, s.year from itemIndexItems as d join itemIndex as s on s.rowid = d.itemID order by d.key",
  );

function builtReplica(wave: readonly WebApiItem[]) {
  const handle = nodeReplicaDriver(mkdtempSync(join(root, "file-")), {
    searchTokenizer: { library: LIBRARY!, version: 1 },
  }).open("replica.sqlite");
  const { db } = handle;
  createReplica(db);
  createReplicaSearchTables(db, 1);
  const build = new ReplicaWriter(db, "build");
  drain(
    build.wave(db, { libraryID: 1, items: wave }, { report: emptyReport() }),
  );
  drain(closeBuild(db));
  return handle;
}

function sync(
  db: ZoteroDatabase,
  later: readonly WebApiItem[],
  removed: readonly string[],
): void {
  if (later.length === 0 && removed.length === 0) return;
  const delta = new ReplicaWriter(db, "delta");
  const report = emptyReport();
  drain(delta.wave(db, { libraryID: 1, items: later }, { report }));
  drain(delta.remove(db, { libraryID: 1, items: removed }, { report }));
  drain(delta.closePass(db, 1, { report }));
  drain(delta.finish(db));
}

function writtenRows(
  later: readonly WebApiItem[],
  {
    wave = WAVE,
    removed = [],
  }: { wave?: readonly WebApiItem[]; removed?: readonly string[] } = {},
) {
  const handle = builtReplica(wave);
  const { db } = handle;
  const unbuilt = unitRows(db);
  while (db.transaction((tx) => writeUnitStep(tx)) > 0);
  sync(db, later, removed);
  const written = searchRows(db);
  const units = unitRows(db);
  const matches = {
    comment: matched(db, "comment : ledgers"),
    abstract: matched(db, 'abstract : "研究方法"'),
    note: matched(db, "note : harbour"),
    address: matched(db, "note : quay"),
  };
  followLocalSearchIndex(db, searchSource(db));
  while (db.transaction((tx) => writePendingSearchRecords(tx, 50)) > 0);
  while (writeLocalUnitStep(db) > 0);
  const recorded = searchRows(db);
  const recordedUnits = unitRows(db);
  handle.close();
  return { written, recorded, unbuilt, units, recordedUnits, matches };
}

function rebuiltRows(
  later: readonly WebApiItem[],
  removed: readonly string[],
  {
    wave = WAVE,
    syncWhile = "queue",
  }: {
    readonly wave?: readonly WebApiItem[];
    readonly syncWhile?: "clear" | "queue";
  } = {},
) {
  const handle = builtReplica(wave);
  const { db } = handle;
  while (db.transaction((tx) => writeUnitStep(tx)) > 0);
  db.run("update itemIndexMeta set value = 0 where key = 'index'");
  const queued = replicaItemIndexBuild(db, 1);
  const clearStep = () =>
    db.transaction((tx) => startReplicaItemIndexStep(tx, 1));
  while (
    !(
      syncWhile === "clear" &&
      db.get("select 1 from itemIndexMeta where key = 'emptied'")
    ) &&
    clearStep()
  );
  if (syncWhile === "clear") sync(db, later, removed);
  while (clearStep());
  while (db.transaction((tx) => queueReplicaSearchRange(tx)));
  if (syncWhile === "queue") sync(db, later, removed);
  while (db.transaction((tx) => writePendingItemRecords(tx, 2)) > 0);
  db.transaction((tx) => finishReplicaSearchIndex(tx));
  const rebuilt = searchRows(db);
  const units = unitRows(db);
  handle.close();
  return { queued, rebuilt, units };
}

describe.skipIf(LIBRARY === null)(
  "the search rows of the replica writer",
  () => {
    it("give each item the creators of the search record of its stored creators, in a build and in a later sync", () => {
      const built = writtenRows([]);
      expect(built.written.map((row) => [row["key"], row["creators"]])).toEqual(
        [
          ["MANYCRE1", expect.stringContaining("World Health Organization")],
          ["NOCREAT1", ""],
          ["ONECREAT", "Ada Lovelace"],
          ["ONENAME1", "Royal Society"],
          ["SAMELST1", "Ada Lovelace; Grace Hopper"],
          ["SAMELST2", "Ada Lovelace; Grace Hopper"],
        ],
      );
      expect(built.written).toEqual(built.recorded);

      const synced = writtenRows([
        item("SAMELST1", 2, { creators: SHARED.toReversed() }),
        item("NOCREAT1", 2, { creators: [person("Alan", "Turing")] }),
        item("ONECREAT", 2, { creators: [] }),
        item("SAMELST2", 2, { creators: SHARED.toReversed() }),
      ]);
      expect(
        synced.written.map((row) => [row["key"], row["creators"]]),
      ).toEqual([
        ["MANYCRE1", built.written[0]!["creators"]],
        ["NOCREAT1", "Alan Turing"],
        ["ONECREAT", ""],
        ["ONENAME1", "Royal Society"],
        ["SAMELST1", "Grace Hopper; Ada Lovelace"],
        ["SAMELST2", "Grace Hopper; Ada Lovelace"],
      ]);
      expect(synced.written).toEqual(synced.recorded);
    });

    it("give the rows of an item index that builds again in place, also when a sync edits, trashes and deletes items while each item is in its queue", () => {
      const later = [
        item("SAMELST1", 2, { creators: SHARED.toReversed() }),
        item("ONECREAT", 2, {
          creators: [person("Ada", "Lovelace")],
          deleted: 1,
        }),
        item("NEWITEM1", 1, { creators: [person("Alan", "Turing")] }),
      ];
      const removed = ["NOCREAT1"];
      const { queued, rebuilt } = rebuiltRows(later, removed);
      expect(queued).toEqual({ done: 0, total: 6 });
      expect(rebuilt).toEqual(writtenRows(later, { removed }).written);
    });

    it("give the rows of an item index that builds again in place when a sync edits, trashes and deletes items after the old texts are cleared and before the queue", () => {
      const later = [
        item("SAMELST1", 2, { creators: SHARED.toReversed() }),
        item("ONECREAT", 2, {
          creators: [person("Ada", "Lovelace")],
          deleted: 1,
        }),
        item("NEWITEM1", 1, { creators: [person("Alan", "Turing")] }),
      ];
      const removed = ["NOCREAT1"];
      const { rebuilt } = rebuiltRows(later, removed, { syncWhile: "clear" });
      expect(rebuilt).toEqual(writtenRows(later, { removed }).written);
    });

    it("keep the units of a current unit index while the item index builds again in place, also when a sync edits, trashes and moves annotations and child notes while each item is in its queue", () => {
      const { rebuilt, units } = rebuiltRows(UNIT_CHANGES, [], {
        wave: UNIT_WAVE,
      });
      const synced = writtenRows(UNIT_CHANGES, { wave: UNIT_WAVE });
      expect(units).not.toEqual([]);
      expect({ rebuilt, units }).toEqual({
        rebuilt: synced.written,
        units: synced.units,
      });
    });

    it("give the units of a fresh build of the local index, after a build and after a sync that edits, trashes, deletes and moves annotations and child notes", () => {
      const built = writtenRows([], { wave: UNIT_WAVE });
      expect(built.unbuilt).toEqual([]);
      expect(
        built.units.map(({ kind, key, paper }) => [kind, key, paper]),
      ).toEqual([
        ["annotation", "ANNOT001", "PAPER001"],
        ["annotation", "ANNOT002", "PAPER001"],
        ["annotation", "ANNOT005", "STANDALN"],
        ["annotation", "ANNOT006", "PAPER001"],
        ["note", "NOTE0001", "PAPER001"],
        ["note", "NOTE0002", "PAPER001"],
        ["note", "NOTE0003", "PAPER001"],
        ["note", "NOTE0004", "PAPER001"],
        ["note", "NOTE0005", "TRASHED2"],
        ["abstract", "PAPER001", "PAPER001"],
      ]);
      expect(built.units).toEqual(built.recordedUnits);
      expect(built.matches).toEqual({
        comment: [],
        abstract: ["PAPER001"],
        note: ["NOTE0001"],
        address: [],
      });

      const synced = writtenRows(UNIT_CHANGES, {
        wave: UNIT_WAVE,
        removed: ["ANNOT005", "NOTE0004"],
      });
      expect(
        synced.units.map(({ kind, key, paper }) => [kind, key, paper]),
      ).toEqual([
        ["annotation", "ANNOT001", "PAPER001"],
        ["annotation", "ANNOT006", "PAPER002"],
        ["note", "NOTE0001", "PAPER001"],
        ["note", "NOTE0003", "PAPER002"],
        ["note", "NOTE0005", "TRASHED2"],
        ["note", "NOTE0009", "PAPER002"],
        ["abstract", "PAPER001", "PAPER001"],
        ["abstract", "PAPER002", "PAPER002"],
      ]);
      expect(synced.units).toEqual(synced.recordedUnits);
      expect(synced.matches).toEqual({
        comment: ["ANNOT001"],
        abstract: ["PAPER001"],
        note: [],
        address: [],
      });
    });
  },
);
