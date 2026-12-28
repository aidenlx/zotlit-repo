import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { ZoteroWriteDatabase } from "@zotlit/db";
import {
  closeBuild,
  MEMBER_RANGE,
  SEARCH_RANGE,
} from "@zotlit/db/__fixtures__/internals";
import {
  appendInbox,
  createReplica,
  deltaSteps,
  drain,
  emptyReport,
  ReplicaWriter,
  waves,
} from "@zotlit/db/replica";
import {
  activityApartFromZotero,
  replicaDigest,
} from "@zotlit/db/replica/invariants";
import {
  createReplicaSearchTables,
  finishReplicaSearchIndex,
  queueReplicaSearchRange,
  replicaItemIndexBuild,
  startReplicaItemIndexStep,
  writePendingItemRecords,
} from "@zotlit/db/search";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import type {
  Collection as WebApiCollection,
  Item as WebApiItem,
} from "@zotlit/zotero-api";

import { nodeReplicaDriver } from "./replica-driver-node.ts";

const LIBRARY = hostLibrary();
const root = mkdtempSync(join(tmpdir(), "zotlit-replica-close-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function builtWaves(count: number) {
  return builtFrom(
    Array.from({ length: count }, (_, n): WebApiItem => {
      const key = `RANGE${String(n).padStart(3, "0")}`;
      return Object.assign({} satisfies Partial<WebApiItem> as WebApiItem, {
        key,
        version: 1,
        library: { type: "user", id: 7, name: "user" },
        data: {
          key,
          version: 1,
          itemType: "book",
          title: `Ranged book ${n}`,
        },
      });
    }),
  );
}

function builtFrom(
  items: readonly WebApiItem[],
  collections: readonly WebApiCollection[] = [],
) {
  const handle = nodeReplicaDriver(mkdtempSync(join(root, "file-")), {
    searchTokenizer: { library: LIBRARY!, version: 1 },
  }).open("replica.sqlite");
  const { db } = handle;
  createReplica(db);
  createReplicaSearchTables(db, 1);
  const writer = new ReplicaWriter(db, "build", {
    now: Temporal.Instant.from("2026-11-30T00:00:00Z"),
  });
  const report = emptyReport();
  if (collections.length > 0)
    drain(writer.wave(db, { libraryID: 1, collections }, { report }));
  for (const wave of waves(items))
    drain(writer.wave(db, { libraryID: 1, items: wave }, { report }));
  return { db, items, close: () => handle.close() };
}

const searchRows = (db: ZoteroWriteDatabase) => ({
  items: db.all(
    "select itemID, key, activity from itemIndexItems order by itemID",
  ),
  index: db.all("select rowid, title from itemIndex order by rowid"),
});

describe.skipIf(LIBRARY === null)("the close of a first sync", () => {
  it("numbers the members of each collection in the order they arrived, across member ranges", () => {
    const library = { type: "user", id: 7, name: "user" } as const;
    const collections = ["MEMBERSA", "MEMBERSB"].map((key) =>
      Object.assign({} as WebApiCollection, {
        key,
        version: 1,
        library,
        data: { key, version: 1, name: key, parentCollection: false },
      }),
    );
    const count = MEMBER_RANGE * 2 + 300;
    const built = builtFrom(
      Array.from({ length: count }, (_, n): WebApiItem => {
        const key = `MEMBER${String(n).padStart(4, "0")}`;
        return Object.assign({} as WebApiItem, {
          key,
          version: 1,
          library,
          data: {
            key,
            version: 1,
            itemType: "book",
            title: `Member ${n}`,
            collections: [n % 3 === 0 ? "MEMBERSA" : "MEMBERSB"],
          },
        });
      }),
      collections,
    );
    drain(closeBuild(built.db));
    expect(
      built.db.all(
        `select c.key, count(*) as members, min(m.orderIndex) as first, max(m.orderIndex) as last,
          sum(m.orderIndex <> m.arrival) as misplaced
        from (select collectionID, orderIndex,
          row_number() over (partition by collectionID order by itemID) - 1 as arrival from collectionItems) as m
        join collections as c using (collectionID) group by c.key order by c.key`,
      ),
    ).toEqual([
      { key: "MEMBERSA", members: 1434, first: 0, last: 1433, misplaced: 0 },
      { key: "MEMBERSB", members: 2866, first: 0, last: 2865, misplaced: 0 },
    ]);
    built.close();
  });

  it("resumes a close stopped inside the search ranges at the first range that is not written, and writes each row once", () => {
    const count = SEARCH_RANGE + 300;
    const whole = builtWaves(count);
    drain(closeBuild(whole.db));
    const stopped = builtWaves(count);
    const close = closeBuild(stopped.db, function* () {
      yield;
      throw new Error("the close passed the stop");
    });
    const writes: string[] = [];
    for (let commits = 0; commits < 3;)
      if (close.next().value === true) commits++;
    close.return(undefined);
    writes.push(
      ...stopped.db
        .all<{ name: string }>(
          "select name from sqlite_schema where name like 'replicaBuild%' order by name",
        )
        .map((row) => row.name),
    );
    expect(writes).toEqual(["replicaBuildSearch"]);
    expect(stopped.db.get("select count(*) as n from itemIndexItems")).toEqual({
      n: SEARCH_RANGE,
    });
    let finished = false;
    drain(
      closeBuild(stopped.db, function* () {
        yield;
        finished = true;
      }),
    );
    expect(finished).toBe(true);
    expect(searchRows(stopped.db)).toEqual(searchRows(whole.db));
    expect(stopped.db.get("select count(*) as n from itemIndexItems")).toEqual({
      n: count,
    });
    whole.close();
    stopped.close();
  });

  it("makes the item index again with the changes of a sync that came after its ends table was dropped", () => {
    const { db, items, close } = builtWaves(30);
    drain(closeBuild(db));
    startReplicaItemIndexStep(db, 2);
    const [edited, deleted] = items;
    const later = new ReplicaWriter(db, "delta");
    const data = { ...edited!.data, title: "Edited book" };
    drain(later.wave(db, { libraryID: 1, items: [{ ...edited!, data }] }));
    drain(later.remove(db, { libraryID: 1, items: [deleted!.key] }));
    while (startReplicaItemIndexStep(db, 2));
    while (queueReplicaSearchRange(db));
    while (writePendingItemRecords(db, 10) > 0);
    finishReplicaSearchIndex(db);
    expect(replicaItemIndexBuild(db, 2)).toBeNull();
    const keysOf = (table: string, word: string) =>
      db
        .all<{ key: string }>(
          `select i.key from ${table} as t join items as i on i.itemID = t.rowid where ${table} match '${word}' order by i.key`,
        )
        .map(({ key }) => key);
    const kept = items.slice(1).filter((item) => item !== deleted);
    expect({
      edited: keysOf("itemIndex", "edited"),
      ends: keysOf("itemEnds", "dited"),
      kept: keysOf("itemIndex", "ranged"),
    }).toEqual({
      edited: [edited!.key],
      ends: [edited!.key],
      kept: kept.map(({ key }) => key),
    });
    close();
  });

  it("writes the key rows of each range before the indexes of the key rows exist, and makes the indexes after the last range", () => {
    const built = builtWaves(SEARCH_RANGE + 300);
    const indexes = () =>
      built.db
        .all<{ name: string }>(
          "select name from sqlite_schema where type = 'index' and tbl_name = 'itemIndexItems' and sql is not null order by name",
        )
        .map((row) => row.name);
    const copying = () =>
      built.db.get(
        "select 1 from sqlite_schema where name = 'replicaBuildSearch'",
      ) !== undefined &&
      built.db.get(
        "select 1 from replicaSyncMeta where key = 'searchCursor'",
      ) !== undefined;
    const atRanges: string[][] = [];
    for (const commit of closeBuild(built.db))
      if (commit && copying()) atRanges.push(indexes());
    expect(atRanges).toEqual(Array.from({ length: 7 }, () => []));
    expect(indexes()).toEqual([
      "itemIndexActivity",
      "itemIndexCitationKeys",
      "itemIndexItemKeys",
      "itemIndexModified",
    ]);
    built.close();
  });
});

const ADDED = "2024-03-01T00:00:00Z";
const UNREADABLE = "0000-01-01T00:00:00+01:00";
const epoch = (iso: string) => Temporal.Instant.from(iso).epochMilliseconds;

function record(key: string, data: Record<string, unknown>): WebApiItem {
  return Object.assign({} satisfies Partial<WebApiItem> as WebApiItem, {
    key,
    version: 1,
    library: { type: "user", id: 7, name: "user" },
    data: {
      key,
      version: 1,
      tags: [],
      relations: {},
      dateAdded: ADDED,
      dateModified: ADDED,
      ...data,
    },
  });
}

const book = (key: string) => record(key, { itemType: "book", title: key });

interface Change {
  readonly modified: string;
  readonly deleted?: boolean;
}

const note = (key: string, parentItem: string, { modified, deleted }: Change) =>
  record(key, {
    itemType: "note",
    parentItem,
    note: `<p>${key}</p>`,
    dateModified: modified,
    ...(deleted && { deleted: true }),
  });

const pdf = (
  key: string,
  parentItem: string,
  { read, deleted = false }: { read?: string; deleted?: boolean } = {},
) =>
  record(key, {
    itemType: "attachment",
    parentItem,
    linkMode: "imported_file",
    filename: `${key}.pdf`,
    contentType: "application/pdf",
    note: "",
    ...(read && { lastRead: epoch(read) / 1000 }),
    ...(deleted && { deleted: true }),
  });

const highlight = (
  key: string,
  parentItem: string,
  { modified, deleted }: Change,
) =>
  record(key, {
    itemType: "annotation",
    parentItem,
    annotationType: "highlight",
    annotationText: key,
    annotationComment: "",
    annotationColor: "#ffd400",
    annotationPageLabel: "1",
    annotationSortIndex: "00000|000000|00000",
    annotationPosition: '{"pageIndex":0,"rects":[[1,2,3,4]]}',
    dateModified: modified,
    ...(deleted && { deleted: true }),
  });

const activityLibrary = () => [
  book("ACT1BARE"),
  book("ACT2NOTE"),
  book("ACT3READ"),
  book("ACT4LINK"),
  book("ACT5ANNO"),
  book("ACT6PAST"),
  book("ACT9BADN"),
  book("ACT9BADA"),
  record("ACT9BADP", {
    itemType: "book",
    title: "ACT9BADP",
    dateAdded: UNREADABLE,
  }),
  note("ACT2OLDN", "ACT2NOTE", { modified: "2024-02-01T00:00:00Z" }),
  note("ACT2NEWN", "ACT2NOTE", { modified: "2024-04-01T00:00:00Z" }),
  note("ACT2GONE", "ACT2NOTE", {
    modified: "2024-06-01T00:00:00Z",
    deleted: true,
  }),
  note("ACT6OLDN", "ACT6PAST", { modified: "2024-01-15T00:00:00Z" }),
  note("ACT9NOTE", "ACT9BADN", { modified: UNREADABLE }),
  note("ACT9PNOT", "ACT9BADP", { modified: "2024-05-20T00:00:00Z" }),
  pdf("ACT9PDFA", "ACT9BADA"),
  record("ACT7SOLO", {
    itemType: "note",
    note: "<p>A note with no parent</p>",
    dateModified: "2024-11-01T00:00:00Z",
  }),
  pdf("ACT3PDFR", "ACT3READ", { read: "2024-05-01T00:00:00Z" }),
  pdf("ACT3TRSH", "ACT3READ", {
    read: "2024-07-01T00:00:00Z",
    deleted: true,
  }),
  record("ACT4URLR", {
    itemType: "attachment",
    parentItem: "ACT4LINK",
    linkMode: "linked_url",
    url: "https://example.org/act4",
    title: "Linked page",
    contentType: "text/html",
    note: "",
    lastRead: epoch("2024-05-15T00:00:00Z") / 1000,
  }),
  pdf("ACT5PDFA", "ACT5ANNO"),
  record("ACT8FILE", {
    itemType: "attachment",
    linkMode: "imported_file",
    filename: "ACT8FILE.pdf",
    contentType: "application/pdf",
    note: "",
  }),
  highlight("ACT3TANN", "ACT3TRSH", { modified: "2024-08-01T00:00:00Z" }),
  highlight("ACT5HIGH", "ACT5PDFA", { modified: "2024-09-01T00:00:00Z" }),
  highlight("ACT5GONE", "ACT5PDFA", {
    modified: "2024-10-01T00:00:00Z",
    deleted: true,
  }),
  highlight("ACT8HIGH", "ACT8FILE", { modified: "2024-12-01T00:00:00Z" }),
  highlight("ACT9HIGH", "ACT9PDFA", { modified: UNREADABLE }),
];

const activityRows = (db: ZoteroWriteDatabase) =>
  db.all(
    "select i.key, k.activity from itemIndexItems as k join items as i on i.itemID = k.itemID order by i.key",
  );

describe.skipIf(LIBRARY === null)("the activity of a first sync", () => {
  it("gives each search row the activity of the Zotero client: the newest of the date added and the children outside the trash", () => {
    const built = builtFrom(activityLibrary());
    const { db } = built;
    drain(closeBuild(db));
    expect(activityApartFromZotero(db)).toEqual([]);
    expect(activityRows(db)).toEqual([
      { key: "ACT1BARE", activity: epoch(ADDED) },
      { key: "ACT2NOTE", activity: epoch("2024-04-01T00:00:00Z") },
      { key: "ACT3READ", activity: epoch("2024-05-01T00:00:00Z") },
      { key: "ACT4LINK", activity: epoch("2024-05-15T00:00:00Z") },
      { key: "ACT5ANNO", activity: epoch("2024-09-01T00:00:00Z") },
      { key: "ACT6PAST", activity: epoch(ADDED) },
      { key: "ACT9BADA", activity: epoch(ADDED) },
      { key: "ACT9BADN", activity: epoch(ADDED) },
      { key: "ACT9BADP", activity: epoch("2024-05-20T00:00:00Z") },
    ]);
    built.close();
  });

  it("gives the same activity when the close stops after any of its commits and continues", () => {
    const whole = builtFrom(activityLibrary());
    drain(closeBuild(whole.db));
    const counted = builtFrom(activityLibrary());
    const commits = [...closeBuild(counted.db)].filter(Boolean).length;
    counted.close();
    const stops: { stop: number; differs: unknown[]; rows: unknown }[] = [];
    for (let stop = 1; stop <= commits; stop++) {
      const stopped = builtFrom(activityLibrary());
      const close = closeBuild(stopped.db);
      for (let seen = 0; seen < stop;) if (close.next().value === true) seen++;
      close.return(undefined);
      drain(closeBuild(stopped.db));
      stops.push({
        stop,
        differs: activityApartFromZotero(stopped.db),
        rows: activityRows(stopped.db),
      });
      stopped.close();
    }
    expect(commits).toBeGreaterThanOrEqual(7);
    expect(stops).toEqual(
      stops.map(({ stop }) => ({
        stop,
        differs: [],
        rows: activityRows(whole.db),
      })),
    );
    whole.close();
  });
});

describe.skipIf(LIBRARY === null)(
  "a later sync that the caller rolls back",
  () => {
    it("leaves every table and the search index as they were after a stop at each step", () => {
      const built = builtWaves(40);
      drain(closeBuild(built.db));
      const { db, items } = built;
      const library = { type: "user", id: 7 } as const;
      const changed = items.slice(0, 30).map((item): WebApiItem => ({
        ...item,
        version: 2,
        data: {
          ...item.data,
          version: 2,
          title: `${String(item.data.title)} again`,
        },
      }));
      const deleted = items.slice(30, 35).map((item) => item.key);
      const steps = () => {
        appendInbox(db, library, { list: "items", values: changed });
        appendInbox(db, library, { list: "deletedItems", values: deleted });
        return deltaSteps(
          db,
          {
            removed: [],
            libraries: [
              {
                library,
                targetVersion: 2,
                notesAccess: true,
                records: changed.length + deleted.length,
              },
            ],
          },
          { now: Temporal.Instant.from("2026-11-30T01:00:00Z") },
        );
      };
      const before = replicaDigest(db);
      db.run("begin immediate");
      const total = [...steps()].length;
      db.run("rollback");
      expect(total).toBeGreaterThan(20);
      for (let stop = 1; stop <= total; stop++) {
        db.run("begin immediate");
        const run = steps();
        for (let step = 0; step < stop; step++) run.next();
        run.return([]);
        db.run("rollback");
        expect(replicaDigest(db), `a stop after step ${stop}`).toEqual(before);
      }
      db.transaction(() => drain(steps()));
      const after = replicaDigest(db);
      expect(after["itemIndex"]).not.toBe(before["itemIndex"]);
      expect(after["itemIndexItems"]).not.toBe(before["itemIndexItems"]);
      built.close();
    });
  },
);
