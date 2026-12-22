import type { StatementSync } from "node:sqlite";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

import { countStatements } from "@zotlit/db-testing";
import { sql } from "@zotlit/sqlite";
import type {
  Collection as WebApiCollection,
  Group as WebApiGroup,
  Item as WebApiItem,
} from "@zotlit/zotero-api";

import {
  buildRecords,
  openNodeReplica,
  openParityPair,
} from "./__fixtures__/parity.ts";
import {
  replicaDigest,
  replicaViolations,
} from "./__fixtures__/replica-invariants.ts";
import { installStatementMeter } from "./__fixtures__/statement-meter.ts";
import { closeBuild } from "./close.ts";
import { createReplica } from "./create.ts";
import type {
  DeltaSync,
  InboxList,
  LibraryChanges,
  RemoteLibrary,
} from "./sync-store.ts";
import {
  appendInbox,
  beginLibraryPass,
  deltaSteps,
  readSyncStatus,
  removeLibrarySteps,
  replaceStagedSettings,
  ReplicaLanguageMismatch,
  replicaLocale,
  stageSettings,
} from "./sync-store.ts";
import { SYNC_TABLES } from "./sync-tables.ts";
import { WAVE_SIZE, waves } from "./wave.ts";
import { drain, emptyReport, ReplicaWriter } from "./writer.ts";

import { connectClient } from "#desktop/node-client.ts";
import { checkDatabaseLayout } from "#item-query/layout.ts";

type WebApiGroupData = WebApiGroup["data"];

const NOW = Temporal.Instant.from("2026-11-26T12:00:00Z");

type Pair = ReturnType<typeof openParityPair>;

interface RecordChanges extends Omit<LibraryChanges, "records"> {
  readonly collections: readonly WebApiCollection[];
  readonly items: readonly WebApiItem[];
  readonly deleted: {
    readonly collections: readonly string[];
    readonly items: readonly string[];
  };
}

interface RecordSync {
  readonly libraries: readonly RecordChanges[];
  readonly removed: readonly RemoteLibrary[];
}

function staged(db: Pair["replica"]["db"], sync: RecordSync): DeltaSync {
  return {
    removed: sync.removed,
    libraries: sync.libraries.map(
      ({ collections, items, deleted, ...changes }) => {
        let records = 0;
        for (const [list, values] of [
          ["collections", collections],
          ["items", items],
          ["deletedItems", deleted.items],
          ["deletedCollections", deleted.collections],
        ] as const satisfies readonly (readonly [
          InboxList,
          readonly unknown[],
        ])[])
          for (const wave of waves<unknown>(values)) {
            appendInbox(db, changes.library, { list, values: wave });
            records += wave.length;
          }
        return { ...changes, records };
      },
    ),
  };
}

function userChanges(pair: Pair): RecordSync {
  const user = pair.records.find((record) => record.group === null)!;
  const bump = <T extends WebApiItem | WebApiCollection>(record: T): T => ({
    ...record,
    version: 99,
    data: { ...record.data, version: 99 },
  });
  return {
    removed: [],
    libraries: [
      {
        library: { type: "user", id: user.library.id },
        targetVersion: 99,
        notesAccess: true,
        collections: user.collections.map(bump),
        items: user.items.slice(0, -1).map((item) => {
          const next = bump(item);
          return typeof next.data.title === "string"
            ? {
                ...next,
                data: { ...next.data, title: `${next.data.title} again` },
              }
            : next;
        }),
        deleted: { collections: [], items: [user.items.at(-1)!.key] },
      },
    ],
  };
}

function snapshot(db: Pair["replica"]["db"]) {
  return {
    items: db.all(sql`select key, version from items order by key`),
    values: db.all(
      sql`select i.key, d.fieldID, v.value from itemData d join items i using (itemID)
        join itemDataValues v using (valueID) order by 1, 2`,
    ),
    creators: db.all(
      sql`select i.key, c.orderIndex, r.lastName from itemCreators c join items i using (itemID)
        join creators r using (creatorID) order by 1, 2`,
    ),
    library: db.get(sql`select version from libraries where libraryID = 1`),
    pending: db.all(
      sql`select objectType, key from replicaPending order by key`,
    ),
    passes: db.all(
      sql`select remoteID, state, sinceVersion from replicaSyncLibraries order by remoteID`,
    ),
  };
}

function recordedReplica() {
  const sqlite = new DatabaseSync(":memory:", {
    enableForeignKeyConstraints: false,
  });
  const sources: string[] = [];
  const prepare = sqlite.prepare.bind(sqlite);
  sqlite.prepare = (source: string) => {
    const statement: StatementSync = prepare(source);
    for (const method of ["all", "get", "run", "iterate"] as const) {
      const call = statement[method].bind(statement) as (
        ...args: unknown[]
      ) => never;
      statement[method] = ((...args: unknown[]) => {
        sources.push(source);
        return call(...args);
      }) as never;
    }
    return statement;
  };
  return {
    sqlite,
    db: connectClient(sqlite),
    sources,
    [Symbol.dispose]: () => sqlite.close(),
  };
}

function longestRun(sources: string[], steps: Generator<unknown>) {
  let mark = sources.length;
  let longest = 0;
  for (let next = steps.next(); !next.done; next = steps.next()) {
    longest = Math.max(longest, sources.length - mark);
    mark = sources.length;
  }
  return Math.max(longest, sources.length - mark);
}

const GROUP: WebApiGroup = {
  id: 77,
  version: 1,
  data: {
    id: 77,
    version: 1,
    name: "New group",
    type: "Private",
    owner: 7,
  } satisfies Partial<WebApiGroupData>,
};

function manyRecords(
  count: number,
  version: number,
  group?: WebApiGroup,
): { collections: WebApiCollection[]; items: WebApiItem[] } {
  const library = group
    ? { type: "group" as const, id: group.id, name: "group" }
    : { type: "user" as const, id: 7, name: "user" };
  const collections = Array.from({ length: 5 }, (_, n) => {
    const key = `COLL000${n}`;
    return {
      key,
      version,
      library,
      data: {
        key,
        version,
        name: `Collection ${n}`,
        parentCollection: false as const,
        relations: {},
      },
    };
  });
  const items = Array.from({ length: count }, (_, n): WebApiItem => {
    const key = `ITEM${String(n).padStart(4, "0")}`;
    const data =
      n % 4 === 3
        ? {
            itemType: "note",
            note: `<p>Note ${n} of version ${version}</p>`,
            parentItem: `ITEM${String(n - 1).padStart(4, "0")}`,
          }
        : {
            itemType: "book",
            title: `Book ${n} of version ${version}`,
            date: "2001",
            creators: [
              {
                creatorType: "author",
                firstName: "Ada",
                lastName: `Writer${n % 50}`,
              },
            ],
            tags: [{ tag: `tag${n % 20}` }],
            collections: [`COLL000${n % 5}`],
          };
    return { key, version, library, data: { key, version, ...data } };
  });
  return { collections, items };
}

function userSync(records: {
  collections: WebApiCollection[];
  items: WebApiItem[];
}): RecordSync {
  return {
    removed: [],
    libraries: [
      {
        library: { type: "user", id: 7 },
        targetVersion: records.items[0]!.version,
        notesAccess: true,
        ...records,
        deleted: { collections: [], items: [] },
      },
    ],
  };
}

function libraryRows(db: Pair["replica"]["db"], groupID: number) {
  const scope = sql`(select libraryID from groups where groupID = ${groupID})`;
  return {
    items: db.all(
      sql`select i.key, i.version, t.typeName from items i join itemTypesCombined t using (itemTypeID) where i.libraryID = ${scope} order by i.key`,
    ),
    values: db.all(
      sql`select i.key, d.fieldID, v.value from itemData d join items i using (itemID) join itemDataValues v using (valueID) where i.libraryID = ${scope} order by 1, 2`,
    ),
    creators: db.all(
      sql`select i.key, c.orderIndex, r.firstName, r.lastName from itemCreators c join items i using (itemID) join creators r using (creatorID) where i.libraryID = ${scope} order by 1, 2`,
    ),
    tags: db.all(
      sql`select i.key, t.name from itemTags x join items i using (itemID) join tags t using (tagID) where i.libraryID = ${scope} order by 1, 2`,
    ),
    notes: db.all(
      sql`select i.key, p.key as parent, n.note from itemNotes n join items i using (itemID) left join items p on p.itemID = n.parentItemID where i.libraryID = ${scope} order by 1`,
    ),
    collections: db.all(
      sql`select key, collectionName from collections where libraryID = ${scope} order by key`,
    ),
    members: db.all(
      sql`select c.key, i.key as item, m.orderIndex from collectionItems m join collections c using (collectionID) join items i using (itemID) where c.libraryID = ${scope} order by 1, 3`,
    ),
  };
}

function createComplete(db: Pair["replica"]["db"]) {
  createReplica(db);
  drain(closeBuild(db));
}

function stepsOf(
  db: Pair["replica"]["db"],
  sync: RecordSync,
  options: Partial<Parameters<typeof deltaSteps>[2]> = {},
) {
  return deltaSteps(db, staged(db, sync), { now: NOW, ...options });
}

installStatementMeter();

describe("the later sync of a replica", () => {
  it("adds tables that the layout check of the readers accepts", () => {
    using pair = openParityPair();
    const { db } = pair.replica;
    const tables = db
      .all<{ name: string }>(
        sql`select name from sqlite_schema where type = 'table' and name like 'replica%' order by name`,
      )
      .map((row) => row.name);
    expect(tables).toEqual([...SYNC_TABLES].sort());
    expect(() => checkDatabaseLayout(db)).not.toThrow();
  });

  it("writes in steps that report the written objects of the total, with the result of one call", () => {
    using stepped = openParityPair();
    using whole = openParityPair();
    const sync = userChanges(stepped);
    const { db } = stepped.replica;
    const steps: { applied: number; total: number }[] = [];
    const result = db.transaction(() => {
      const run = stepsOf(db, sync);
      for (;;) {
        const next = run.next();
        if (next.done) return next.value;
        if (next.value) steps.push(next.value);
      }
    });
    expect(replicaViolations(db, { complete: true })).toEqual([]);
    const total =
      sync.libraries[0]!.collections.length +
      sync.libraries[0]!.items.length +
      sync.libraries[0]!.deleted.items.length;
    expect(steps.length).toBeGreaterThan(2);
    expect(steps.every((step) => step.total === total)).toBe(true);
    expect(steps.map((step) => step.applied)).toEqual(
      steps.map((step) => step.applied).toSorted((a, b) => a - b),
    );
    expect(steps.at(-1)!.applied).toBe(total);
    expect(result).toEqual(
      whole.replica.db.transaction(() =>
        drain(stepsOf(whole.replica.db, userChanges(whole))),
      ),
    );
    expect(snapshot(db)).toEqual(snapshot(whole.replica.db));
  });

  it("leaves every table and the search index as they were when the caller rolls back after each step, and a later sync writes all of it", () => {
    using whole = openParityPair();
    whole.replica.db.transaction(() =>
      drain(stepsOf(whole.replica.db, userChanges(whole))),
    );
    using pair = openParityPair();
    const { db } = pair.replica;
    const before = snapshot(db);
    const all = db.transaction(() => [...stepsOf(db, userChanges(pair))]);
    expect(all.length).toBeGreaterThan(10);
    using fresh = openParityPair();
    const freshDb = fresh.replica.db;
    expect(snapshot(freshDb)).toEqual(before);
    const freshBefore = replicaDigest(freshDb);
    for (let stop = 1; stop <= all.length; stop++) {
      freshDb.run(sql`begin immediate`);
      const run = stepsOf(freshDb, userChanges(fresh));
      for (let step = 0; step < stop; step++) run.next();
      run.return([]);
      freshDb.run(sql`rollback`);
      expect(replicaDigest(freshDb), `a stop after step ${stop}`).toEqual(
        freshBefore,
      );
    }
    freshDb.transaction(() => drain(stepsOf(freshDb, userChanges(fresh))));
    expect(snapshot(freshDb)).toEqual(snapshot(whole.replica.db));
  });

  it("reports a sync that changes only the read time of a group attachment, and stores 0 as no read time", () => {
    using pair = openParityPair();
    const { db } = pair.replica;
    const library = {
      type: "user",
      id: pair.records.find((record) => record.group === null)!.library.id,
    } as const;
    const lastRead = () =>
      db.get<{ lastRead: number | null }>(
        sql`select a.lastRead from itemAttachments a join items i using (itemID)
          join groups g using (libraryID) where g.groupID = 4815 and i.key = 'PDF2GRUP'`,
      )!.lastRead;
    const pass = (value: number | null) => {
      beginLibraryPass(db, { library, sinceVersion: 0, targetVersion: 0 });
      stageSettings(db, library, {
        lastRead_g4815_PDF2GRUP: value,
        lastRead_g4815_ABSENT22: 5,
      });
      return db
        .transaction(() =>
          drain(
            stepsOf(db, {
              removed: [],
              libraries: [
                {
                  library,
                  targetVersion: 0,
                  notesAccess: true,
                  collections: [],
                  items: [],
                  deleted: { collections: [], items: [] },
                },
              ],
            }),
          ),
        )
        .map(({ applied, removed }) => ({ applied, removed }));
    };
    expect(pass(1700000000)).toEqual([{ applied: 1, removed: 0 }]);
    expect(lastRead()).toBe(1700000000);
    expect(pass(1700000000)).toEqual([{ applied: 0, removed: 0 }]);
    expect(pass(0)).toEqual([{ applied: 1, removed: 0 }]);
    expect(lastRead()).toBeNull();
    expect(db.get(sql`select count(*) as n from replicaSyncSettings`)).toEqual({
      n: 0,
    });
  });

  it("removes a group library in steps of one wave each, with no orphan row, also an item with an empty key", () => {
    using pair = openParityPair();
    const { db } = pair.replica;
    db.run(
      sql`update items set key = '' where itemID = (select min(itemID) from items where libraryID != 1)`,
    );
    let steps = 0;
    const [removed] = db.transaction(() => {
      const run = stepsOf(db, {
        removed: [{ type: "group", id: 4815 }],
        libraries: [],
      });
      for (;;) {
        const next = run.next();
        if (next.done) return next.value;
        steps++;
      }
    });
    expect(replicaViolations(db, { complete: true })).toEqual([]);
    expect(steps).toBeGreaterThan(2);
    expect(removed).toMatchObject({ outcome: "removed" });
    expect(removed!.removed).toBeGreaterThan(0);
    expect(db.all(sql`select * from groups`)).toEqual([]);
    expect(db.all(sql`select libraryID from libraries`)).toEqual([
      { libraryID: 1 },
    ]);
    expect(db.all(sql`select 1 from items where libraryID != 1`)).toEqual([]);
    expect(db.all(sql`select 1 from collections where libraryID != 1`)).toEqual(
      [],
    );
  });

  it("reads each two-digit year of a later sync by the year of its time", () => {
    const replica = openNodeReplica();
    const { db } = replica;
    try {
      createComplete(db);
      const keys = ["YEAR0001", "YEAR0002", "YEAR0003"];
      db.transaction(() =>
        drain(
          stepsOf(
            db,
            {
              removed: [],
              libraries: [
                {
                  library: { type: "user", id: 7 },
                  targetVersion: 5,
                  notesAccess: true,
                  collections: [],
                  items: keys.map((key) => ({
                    key,
                    version: 5,
                    library: { type: "user", id: 7, name: "user" },
                    data: { key, version: 5, itemType: "book", date: "1/1/30" },
                  })),
                  deleted: { collections: [], items: [] },
                },
              ],
            },
            { now: Temporal.Instant.from("2031-06-01T00:00:00Z") },
          ),
        ),
      );
      expect(
        db.all(
          sql`select v.value from items i join itemData d using (itemID)
            join fieldsCombined f using (fieldID) join itemDataValues v using (valueID)
            where f.fieldName = 'date' order by i.key`,
        ),
      ).toEqual(keys.map(() => ({ value: "2030-01-01 1/1/30" })));
    } finally {
      replica.close();
    }
  });

  it("records the language of the first sync, also the default one, and refuses a sync in another language with no change", () => {
    const replica = openNodeReplica();
    const { db } = replica;
    try {
      createComplete(db);
      const sync = (key: string): RecordSync => ({
        removed: [],
        libraries: [
          {
            library: { type: "user", id: 7 },
            targetVersion: 5,
            notesAccess: true,
            collections: [],
            items: [
              {
                key,
                version: 5,
                library: { type: "user", id: 7, name: "user" },
                data: { key, version: 5, itemType: "book", date: "01/02/2020" },
              },
            ],
            deleted: { collections: [], items: [] },
          },
        ],
      });
      const run = (key: string, locale?: string) =>
        db.transaction(() => drain(stepsOf(db, sync(key), { locale })));
      const dates = () =>
        db.all(
          sql`select i.key, v.value from items i join itemData d using (itemID)
            join fieldsCombined f using (fieldID) join itemDataValues v using (valueID)
            where f.fieldName = 'date' order by i.key`,
        );
      run("DATE0001");
      expect(replicaLocale(db)).toBe("en-US");
      const before = dates();
      expect(() => run("DATE0002", "en-GB")).toThrow(ReplicaLanguageMismatch);
      expect(dates()).toEqual(before);
      expect(replicaLocale(db)).toBe("en-US");
      run("DATE0002", "en-US");
      expect(dates()).toEqual([
        { key: "DATE0001", value: "2020-01-02 01/02/2020" },
        { key: "DATE0002", value: "2020-01-02 01/02/2020" },
      ]);
    } finally {
      replica.close();
    }
  });

  it("keeps a pending and a skipped record, writes the pending one when its parent arrives in a later sync, and forgets a deleted one", () => {
    const replica = openNodeReplica();
    const { db } = replica;
    try {
      createComplete(db);
      const item = (
        key: string,
        version: number,
        data: Record<string, unknown>,
      ): WebApiItem => ({
        key,
        version,
        library: { type: "user", id: 7, name: "user" },
        data: { key, version, itemType: "book", ...data },
      });
      const pass = (
        targetVersion: number,
        items: WebApiItem[],
        deleted: string[] = [],
      ) => {
        const [applied] = db.transaction(() =>
          drain(
            stepsOf(db, {
              removed: [],
              libraries: [
                {
                  library: { type: "user", id: 7 },
                  targetVersion,
                  notesAccess: true,
                  collections: [],
                  items,
                  deleted: { collections: [], items: deleted },
                },
              ],
            }),
          ),
        );
        expect(replicaViolations(db, { complete: true })).toEqual([]);
        return applied!;
      };
      const kept = () => ({
        pending: db.all(sql`select key from replicaPending order by key`),
        skipped: db.all(
          sql`select key, vocabularyVersion from replicaSkipped order by key`,
        ),
      });
      const vocabulary = Number(
        db.get<{ version: number }>(
          sql`select version from version where schema = 'globalSchema'`,
        )!.version,
      );

      const first = pass(3, [
        item("CHILD001", 2, {
          itemType: "note",
          note: "<p>A note</p>",
          parentItem: "PARENT01",
        }),
        item("UNKNOWN1", 3, { itemType: "spaceship" }),
        item("DOOMED01", 3, {
          itemType: "note",
          note: "<p>B</p>",
          parentItem: "ABSENT01",
        }),
      ]);
      expect(first.pending.map((problem) => problem.key).sort()).toEqual([
        "CHILD001",
        "DOOMED01",
      ]);
      expect(first.skipped.map((problem) => problem.key)).toEqual(["UNKNOWN1"]);
      expect(kept()).toEqual({
        pending: [{ key: "CHILD001" }, { key: "DOOMED01" }],
        skipped: [{ key: "UNKNOWN1", vocabularyVersion: vocabulary }],
      });
      expect(
        db.get(sql`select version from libraries where libraryID = 1`),
      ).toEqual({ version: 3 });
      expect(readSyncStatus(db)[0]!.retained).toEqual({
        deferred: 2,
        skipped: 1,
      });

      const second = pass(
        5,
        [item("PARENT01", 5, { title: "A parent" })],
        ["DOOMED01"],
      );
      expect(second.skipped).toEqual([]);
      expect(second.pending).toEqual([]);
      expect(db.all(sql`select key from items order by key`)).toEqual([
        { key: "CHILD001" },
        { key: "PARENT01" },
      ]);
      expect(kept()).toEqual({
        pending: [],
        skipped: [{ key: "UNKNOWN1", vocabularyVersion: vocabulary }],
      });
      expect(
        db.get(sql`select version from libraries where libraryID = 1`),
      ).toEqual({ version: 5 });
    } finally {
      replica.close();
    }
  });

  it("stages a large settings response in a few multi-row statements, and replaces the earlier staging", () => {
    const sqlite = new DatabaseSync(":memory:", {
      enableForeignKeyConstraints: false,
    });
    try {
      const statements = countStatements(sqlite);
      const db = connectClient(sqlite);
      createReplica(db);
      const library = { type: "user", id: 7 } as const;
      beginLibraryPass(db, { library, sinceVersion: 0, targetVersion: 5 });
      stageSettings(db, library, { lastRead_g1_OLDENTRY: 1 });
      const settings = Object.fromEntries(
        Array.from({ length: 2000 }, (_, n) => [
          `lastRead_g1_${String(n).padStart(8, "0")}`,
          n % 3 === 0 ? null : n,
        ]),
      );
      const before = statements();
      replaceStagedSettings(db, library, settings);
      expect(statements() - before).toBeLessThanOrEqual(
        Math.ceil(2000 / WAVE_SIZE) + 6,
      );
      expect(
        Object.fromEntries(
          db
            .all<{ key: string; value: number | null }>(
              sql`select key, value from replicaSyncSettings where libraryType = 'user' and remoteID = 7`,
            )
            .map((row) => [
              row.key,
              row.value === null ? null : Number(row.value),
            ]),
        ),
      ).toEqual(settings);
    } finally {
      sqlite.close();
    }
  });

  it("yields after each statement of a first-sync wave of 200 records, and of a later sync of 2,000 changed records, and a stop rolls all of it back", () => {
    using first = recordedReplica();
    createReplica(first.db);
    const writer = new ReplicaWriter(first.db, "build");
    const wave = manyRecords(WAVE_SIZE, 1);
    drain(
      writer.wave(first.db, { libraryID: 1, collections: wave.collections }),
    );
    const report = emptyReport();
    const steps = writer.wave(
      first.db,
      { libraryID: 1, items: wave.items },
      { report },
    );
    const waveLongest = longestRun(first.sources, steps);
    expect(report.written).toBe(WAVE_SIZE);
    expect(waveLongest).toBeLessThanOrEqual(1);
    using recorded = recordedReplica();
    const { db, sources } = recorded;
    createComplete(db);
    db.transaction(() => drain(stepsOf(db, userSync(manyRecords(2_000, 1)))));
    const before = snapshot(db);
    const changed = userSync(manyRecords(2_000, 2));
    for (const stop of [50, Infinity]) {
      db.run(sql`begin immediate`);
      const run = deltaSteps(db, staged(db, changed), { now: NOW });
      let mark = sources.length;
      let longest = 0;
      let steps = 0;
      for (let next = run.next(); !next.done; next = run.next()) {
        longest = Math.max(longest, sources.length - mark);
        mark = sources.length;
        if (++steps === stop) break;
      }
      run.return([]);
      db.run(sql`rollback`);
      expect(steps).toBeGreaterThanOrEqual(Math.min(stop, 100));
      expect(longest).toBeLessThanOrEqual(1);
      expect(snapshot(db)).toEqual(before);
    }
    db.transaction(() => drain(stepsOf(db, changed)));
    expect(
      db.get(sql`select count(*) as n from items where version = 2`),
    ).toEqual({ n: 2_000 });
    expect(replicaViolations(db, { complete: true })).toEqual([]);
  });

  it("adds a new library of 2,000 records to a complete replica with no delete statement, as a first sync writes it", () => {
    using recorded = recordedReplica();
    const { db, sources } = recorded;
    createComplete(db);
    db.transaction(() => drain(stepsOf(db, userSync(manyRecords(500, 1)))));
    const records = manyRecords(2_000, 1, GROUP);
    const start = sources.length;
    db.transaction(() =>
      drain(
        stepsOf(db, {
          removed: [],
          libraries: [
            {
              library: { type: "group", id: GROUP.id },
              group: GROUP,
              targetVersion: 1,
              notesAccess: true,
              ...records,
              deleted: { collections: [], items: [] },
            },
          ],
        }),
      ),
    );
    expect(
      sources
        .slice(start)
        .filter(
          (source) =>
            /^\s*delete\b/iu.test(source) &&
            !/replica(?:Inbox|SyncMeta)/u.test(source),
        ),
    ).toEqual([]);
    expect(replicaViolations(db, { complete: true })).toEqual([]);
    const built = openNodeReplica();
    try {
      createReplica(built.db);
      buildRecords(built.db, [{ group: GROUP, ...records }]);
      expect(libraryRows(db, GROUP.id)).toEqual(
        libraryRows(built.db, GROUP.id),
      );
    } finally {
      built.close();
    }
  });
  it("applies 450 changed read times of group attachments in slices of at most 200 rows", () => {
    using recorded = recordedReplica();
    const { db } = recorded;
    createComplete(db);
    const library = { type: "group", id: GROUP.id } as const;
    const keys = Array.from(
      { length: 450 },
      (_, n) => `PDF${String(n).padStart(5, "0")}`,
    );
    const changes = (items: WebApiItem[]) => ({
      removed: [],
      libraries: [
        {
          library,
          group: GROUP,
          targetVersion: 1,
          notesAccess: true,
          collections: [],
          items,
          deleted: { collections: [], items: [] },
        },
      ],
    });
    db.transaction(() =>
      drain(
        stepsOf(
          db,
          changes(
            keys.map((key) => ({
              key,
              version: 1,
              library: { type: "group", id: GROUP.id, name: "group" },
              data: {
                key,
                version: 1,
                itemType: "attachment",
                linkMode: "linked_url",
                url: `https://example.org/${key}`,
              },
            })),
          ),
        ),
      ),
    );
    const user = { type: "user", id: 7 } as const;
    beginLibraryPass(db, { library: user, sinceVersion: 1, targetVersion: 1 });
    stageSettings(
      db,
      user,
      Object.fromEntries(
        keys.map((key, n) => [`lastRead_g${GROUP.id}_${key}`, 1700000000 + n]),
      ),
    );
    const [applied] = db.transaction(() =>
      drain(
        stepsOf(db, {
          removed: [],
          libraries: [
            {
              library: user,
              targetVersion: 1,
              notesAccess: true,
              collections: [],
              items: [],
              deleted: { collections: [], items: [] },
            },
          ],
        }),
      ),
    );
    expect(applied?.applied).toBe(450);
    expect(
      db.get(
        sql`select count(*) as n from itemAttachments where lastRead >= 1700000000`,
      ),
    ).toEqual({ n: 450 });
  });

  const book = (key: string): WebApiItem => ({
    key,
    version: 1,
    library: { type: "user", id: 7, name: "user" },
    data: { key, version: 1, itemType: "book", title: key },
  });
  const notesOf = (parentItem: string, count: number): WebApiItem[] =>
    Array.from({ length: count }, (_, n) => {
      const key = `NOTE${String(n).padStart(4, "0")}`;
      return {
        key,
        version: 1,
        library: { type: "user", id: 7, name: "user" },
        data: {
          key,
          version: 1,
          itemType: "note",
          note: `<p>${key}</p>`,
          parentItem,
        },
      };
    });

  it("releases 600 pending records in waves of 200, with one statement between two yields", () => {
    using recorded = recordedReplica();
    const { db, sources } = recorded;
    createComplete(db);
    db.transaction(() =>
      drain(
        stepsOf(
          db,
          userSync({ collections: [], items: notesOf("PARENT01", 600) }),
        ),
      ),
    );
    expect(db.get(sql`select count(*) as n from replicaPending`)).toEqual({
      n: 600,
    });
    const writer = new ReplicaWriter(db, "delta");
    const sizes: number[] = [];
    const wave = writer.wave.bind(writer);
    writer.wave = (target, records, options) => {
      sizes.push(records.items?.length ?? 0);
      return wave(target, records, options);
    };
    const longest = db.transaction(() =>
      longestRun(
        sources,
        writer.wave(db, { libraryID: 1, items: [book("PARENT01")] }),
      ),
    );
    expect(sizes).toEqual([1, 200, 200, 200]);
    expect(longest).toBeLessThanOrEqual(1);
    expect(writer.pending).toBe(0);
    expect(
      db.get(
        sql`select count(*) as n from itemNotes where parentItemID is not null`,
      ),
    ).toEqual({ n: 600 });
  });

  it("removes a parent with 2,000 child notes in slices of at most 200 items, with one statement between two yields", () => {
    using recorded = recordedReplica();
    const { db, sources } = recorded;
    createComplete(db);
    db.transaction(() =>
      drain(
        stepsOf(
          db,
          userSync({
            collections: [],
            items: [book("PARENT01"), ...notesOf("PARENT01", 2_000)],
          }),
        ),
      ),
    );
    const writer = new ReplicaWriter(db, "delta");
    const start = sources.length;
    const longest = db.transaction(() =>
      longestRun(
        sources,
        writer.remove(db, { libraryID: 1, items: ["PARENT01"] }),
      ),
    );
    expect(longest).toBeLessThanOrEqual(1);
    expect(
      sources
        .slice(start)
        .filter((source) => source.startsWith('delete from "itemNotes" ')),
    ).toHaveLength(Math.ceil(2_001 / WAVE_SIZE));
    expect(db.get(sql`select count(*) as n from items`)).toEqual({ n: 0 });
    expect(replicaViolations(db, { complete: true })).toEqual([]);
  });

  it("applies a later sync of 2,000 records from the inbox, with one wave of decoded records at a time", () => {
    using recorded = recordedReplica();
    const { db, sources } = recorded;
    createComplete(db);
    const sizes: number[] = [];
    const wave = Object.getOwnPropertyDescriptor(
      ReplicaWriter.prototype,
      "wave",
    )!.value as ReplicaWriter["wave"];
    const spy = vi
      .spyOn(ReplicaWriter.prototype, "wave")
      .mockImplementation(function (this: ReplicaWriter, ...args) {
        sizes.push(args[1].items?.length ?? args[1].collections?.length ?? 0);
        return wave.apply(this, args);
      });
    try {
      const changes = staged(db, userSync(manyRecords(2_000, 1)));
      expect(changes.libraries[0]).toEqual({
        library: { type: "user", id: 7 },
        targetVersion: 1,
        notesAccess: true,
        records: 2_005,
      });
      expect(db.get(sql`select count(*) as n from replicaInbox`)).toEqual({
        n: 11,
      });
      const start = sources.length;
      db.transaction(() => drain(deltaSteps(db, changes, { now: NOW })));
      expect(Math.max(...sizes)).toBe(WAVE_SIZE);
      expect(
        sources
          .slice(start)
          .filter((source) => source.includes("from replicaInbox where")),
      ).toHaveLength(2 * 11 + 1);
      expect(db.get(sql`select count(*) as n from replicaInbox`)).toEqual({
        n: 0,
      });
      expect(db.get(sql`select count(*) as n from items`)).toEqual({
        n: 2_000,
      });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("the compare mark and the counters of a later sync", () => {
  const userItem = (
    key: string,
    version: number,
    data: Record<string, unknown> = {},
  ): WebApiItem => ({
    key,
    version,
    library: { type: "user", id: 7, name: "reader" },
    data: { key, version, itemType: "book", title: key, ...data },
  });
  const childNote = (key: string, version: number, parentItem: string) =>
    userItem(key, version, {
      itemType: "note",
      note: `<p>${key}</p>`,
      parentItem,
    });
  const marks = (db: Pair["replica"]["db"]) =>
    db.all(
      sql`select key from replicaSyncMeta where key like 'compareInFull:%'`,
    );
  const later = (
    targetVersion: number,
    items: WebApiItem[],
    deleted: string[] = [],
  ): RecordSync => ({
    removed: [],
    libraries: [
      {
        library: { type: "user", id: 7 },
        targetVersion,
        notesAccess: true,
        collections: [],
        items,
        deleted: { collections: [], items: deleted },
      },
    ],
  });

  it("keeps the compare mark that a removal of the same apply sets again", () => {
    using recorded = recordedReplica();
    const { db } = recorded;
    createComplete(db);
    db.transaction(() =>
      drain(
        stepsOf(
          db,
          later(1, [
            userItem("PARENT01", 1),
            childNote("CHILD001", 1, "PARENT01"),
          ]),
        ),
      ),
    );
    db.run(
      sql`insert into replicaSyncMeta (key, value) values ('compareInFull:1', 1)`,
    );
    db.transaction(() =>
      drain(
        stepsOf(
          db,
          later(2, [childNote("CHILD001", 2, "PARENT02")], ["PARENT01"]),
        ),
      ),
    );
    expect(marks(db)).toEqual([{ key: "compareInFull:1" }]);
  });

  it("consumes the compare mark in an apply that sets none", () => {
    using recorded = recordedReplica();
    const { db } = recorded;
    createComplete(db);
    db.transaction(() =>
      drain(stepsOf(db, later(1, [userItem("PARENT01", 1)]))),
    );
    db.run(
      sql`insert into replicaSyncMeta (key, value) values ('compareInFull:1', 1)`,
    );
    db.transaction(() =>
      drain(stepsOf(db, later(2, [userItem("PARENT01", 2)]))),
    );
    expect(marks(db)).toEqual([]);
  });

  it("deletes the compare mark of a removed library and counts its waiting records no more", () => {
    using recorded = recordedReplica();
    const { db } = recorded;
    createComplete(db);
    db.transaction(() =>
      drain(stepsOf(db, later(1, [childNote("CHILD001", 1, "ABSENT01")]))),
    );
    db.run(
      sql`insert into replicaSyncMeta (key, value) values ('compareInFull:1', 1)`,
    );
    const writer = new ReplicaWriter(db, "delta");
    expect(writer.pending).toBe(1);
    db.transaction(() =>
      drain(
        removeLibrarySteps(db, writer, { library: { type: "user", id: 7 } }),
      ),
    );
    expect(marks(db)).toEqual([]);
    expect(writer.pending).toBe(0);
  });

  it("leaves an item whose present version the writer refuses out of a language rebuild, with its collection memberships, as a first sync of the same account does", () => {
    using recorded = recordedReplica();
    const { db } = recorded;
    createComplete(db);
    const collection: WebApiCollection = {
      key: "COLL0001",
      version: 1,
      library: { type: "user", id: 7, name: "reader" },
      data: {
        key: "COLL0001",
        version: 1,
        name: "Reading",
        parentCollection: false,
        relations: {},
      },
    };
    db.transaction(() =>
      drain(
        stepsOf(db, {
          ...later(1, [userItem("PAPER001", 1, { collections: ["COLL0001"] })]),
          libraries: [
            {
              ...later(1, [
                userItem("PAPER001", 1, { collections: ["COLL0001"] }),
              ]).libraries[0]!,
              collections: [collection],
            },
          ],
        }),
      ),
    );
    const members = (from: typeof db) =>
      from.all(
        sql`select c.key as collection, i.key as item from collectionItems join collections as c using (collectionID)
          join items as i using (itemID)`,
      );
    expect(members(db)).toEqual([{ collection: "COLL0001", item: "PAPER001" }]);
    using rebuilt = recordedReplica();
    createComplete(rebuilt.db);
    rebuilt.db.transaction(() =>
      drain(
        stepsOf(
          rebuilt.db,
          {
            removed: [],
            libraries: [
              {
                ...later(2, [
                  userItem("PAPER001", 2, {
                    itemType: "spaceship",
                    collections: ["COLL0001"],
                  }),
                ]).libraries[0]!,
                collections: [collection],
              },
            ],
          },
          { locale: "de-DE" },
        ),
      ),
    );
    expect(members(rebuilt.db)).toEqual([]);
    expect(
      rebuilt.db.get(sql`select 1 from items where key = 'PAPER001'`),
    ).toBeUndefined();
  });
});
