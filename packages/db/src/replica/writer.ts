import type { ZoteroDatabase } from "#client/database.ts";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import type { Item as WebApiItem } from "@zotlit/zotero-api";
import { instantToSql } from "@zotlit/zotero-compat";

import type {
  ReplicaBatch,
  ReplicaProblem,
  ReplicaRecords,
} from "./normalize.ts";
import { normalize } from "./normalize.ts";
import type { ReplicaVocabulary } from "./vocabulary.ts";
import { readVocabulary } from "./vocabulary.ts";
import { WAVE_SIZE, waves } from "./wave.ts";

import { USER_LIBRARY_ID } from "#lib/constants.ts";
import { zoteroActivity } from "#queries/index-items.ts";
import { changesWriteUnits, writeUnits } from "#search/units.ts";

export type WriterMode = "build" | "delta";

export interface WriterOptions {
  readonly now?: Temporal.Instant;
  readonly timeZone?: string;
  readonly locale?: string;
  readonly currentYear?: number;
}

export interface WaveReport {
  written: number;
  removed: number;
  readonly pending: ReplicaProblem[];
  readonly skipped: ReplicaProblem[];
}

export function emptyReport(): WaveReport {
  return { written: 0, removed: 0, pending: [], skipped: [] };
}

export interface LibraryRecords extends ReplicaRecords {
  readonly libraryID: number;
}

export interface LibraryKeys {
  readonly libraryID: number;
  readonly collections?: readonly string[];
  readonly items?: readonly string[];
}

export const json = (value: unknown) => JSON.stringify(value);
const ids = (rows: readonly { id: unknown }[]) =>
  rows.map((row) => Number(row.id));
export const list = (values: readonly unknown[]) =>
  sql`(select value from json_each(${json(values)}))`;

export const changedRows = (db: ZoteroDatabase) =>
  Number(db.get<{ n: number }>(sql`select changes() as n`)!.n);

export function* sliced(db: ZoteroDatabase, statement: SQL): Generator<void> {
  for (;;) {
    db.run(statement);
    const changed = changedRows(db);
    yield;
    if (changed === 0) return;
  }
}

export const hasTable = (db: ZoteroDatabase, name: string) =>
  db.get(
    sql`select 1 from sqlite_schema where type = 'table' and name = ${name}`,
  ) !== undefined;

export const ACTIVITY = zoteroActivity(sql.raw("i"));

const forgetSkipped = (libraryID: number, named: SQL) =>
  sql`delete from replicaSkipped where libraryID = ${libraryID} and key in ${named} returning key`;

const restoreCollections = (named: SQL) =>
  sql`delete from deletedCollections where collectionID in ${named}`;

export function parentsOf(
  db: ZoteroDatabase,
  childIDs: readonly number[],
): number[] {
  const named = list(childIDs);
  return ids(
    db.all<{
      id: number;
    }>(sql`select n.parentItemID as id from itemNotes as n where n.itemID in ${named} and n.parentItemID is not null
      union select a.parentItemID from itemAttachments as a where a.itemID in ${named} and a.parentItemID is not null
      union select a.parentItemID from itemAnnotations as n join itemAttachments as a on a.itemID = n.parentItemID
        where n.itemID in ${named} and a.parentItemID is not null`),
  );
}

export function* refreshActivity(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): Generator<void> {
  for (const slice of waves(itemIDs)) {
    db.run(sql`update itemIndexItems set activity = (select ${ACTIVITY} from items as i where i.itemID = itemIndexItems.itemID)
      where itemID in ${list(slice)}`);
    yield;
  }
}

interface WriterFacts {
  lastItemID: number;
  lastCollectionID: number;
  nextValueID: number;
  nextCreatorID: number;
  pendingItems: number;
  pendingCollections: number;
  skipped: number;
  search: boolean;
  staged: boolean;
  units: boolean;
}

function readFacts(db: ZoteroDatabase) {
  const facts = db.get<
    Record<keyof WriterFacts | "vocabulary" | "foreignKeys", unknown>
  >(
    sql`select
      (select foreign_keys from pragma_foreign_keys) as foreignKeys,
      (select coalesce(max(itemID), 0) from items) as lastItemID,
      (select coalesce(max(collectionID), 0) from collections) as lastCollectionID,
      (select coalesce(max(valueID), 0) + 1 from itemDataValues) as nextValueID,
      (select coalesce(max(creatorID), 0) + 1 from creators) as nextCreatorID,
      (select count(*) from replicaPending where objectType = 'item') as pendingItems,
      (select count(*) from replicaPending where objectType = 'collection') as pendingCollections,
      (select count(*) from replicaSkipped) as skipped,
      exists (select 1 from sqlite_schema where name = 'itemIndex') as search,
      exists (select 1 from sqlite_schema where name = 'replicaBuildSearch') as staged,
      exists (select 1 from sqlite_schema where name = 'unitIndexMeta') as units,
      (select version from version where schema = 'globalSchema') as vocabulary`,
  )!;
  if (Number(facts.foreignKeys) !== 0) {
    throw new Error(
      "The replica writer needs a connection with foreign keys off; open it with pragma foreign_keys = off",
    );
  }
  return {
    facts: {
      lastItemID: Number(facts.lastItemID),
      lastCollectionID: Number(facts.lastCollectionID),
      nextValueID: Number(facts.nextValueID),
      nextCreatorID: Number(facts.nextCreatorID),
      pendingItems: Number(facts.pendingItems),
      pendingCollections: Number(facts.pendingCollections),
      skipped: Number(facts.skipped),
      search: Number(facts.search) === 1,
      staged: Number(facts.staged) === 1,
      units: Number(facts.units) === 1 && changesWriteUnits(db),
    } satisfies WriterFacts,
    vocabulary: Number(facts.vocabulary ?? 0),
  };
}

export const compareKey = (libraryID: number) => `compareInFull:${libraryID}`;

function unreport(
  report: WaveReport,
  objectType: ReplicaProblem["objectType"],
  keys: ReadonlySet<string>,
): void {
  for (let i = report.pending.length - 1; i >= 0; i--) {
    const problem = report.pending[i]!;
    if (problem.objectType === objectType && keys.has(problem.key))
      report.pending.splice(i, 1);
  }
}

function without(batch: ReplicaBatch, keys: ReadonlySet<string>): ReplicaBatch {
  const keep = <Row extends readonly unknown[]>(rows: Row[]) =>
    rows.filter((row) => !keys.has(row[0] as string));
  return {
    ...batch,
    items: keep(batch.items),
    fields: keep(batch.fields),
    creators: keep(batch.creators),
    tags: keep(batch.tags),
    members: keep(batch.members),
    relations: keep(batch.relations),
    notes: keep(batch.notes),
    attachments: keep(batch.attachments),
    annotations: keep(batch.annotations),
    trash: batch.trash.filter((key) => !keys.has(key)),
    groupItems: keep(batch.groupItems),
    search: keep(batch.search),
    searchCreators: keep(batch.searchCreators),
  };
}

export class ReplicaWriter {
  readonly mode: WriterMode;
  readonly #vocabulary: ReplicaVocabulary;
  readonly #facts: WriterFacts;
  readonly #options: {
    timeZone: string;
    locale: string | undefined;
    currentYear: number;
    writtenAt: string;
  };
  readonly #vocabularyVersion: number;
  readonly #affected = new Set<number>();
  readonly #children = new Set<number>();
  readonly #tags = new Set<number>();
  readonly #groupAttachments = new Set<number>();
  readonly #parented = new Set<number>();

  constructor(
    db: ZoteroDatabase,
    mode: WriterMode,
    {
      timeZone = Temporal.Now.timeZoneId(),
      now = Temporal.Now.instant(),
      currentYear = now.toZonedDateTimeISO(timeZone).year,
      locale,
    }: WriterOptions = {},
  ) {
    const { facts, vocabulary } = readFacts(db);
    this.mode = mode;
    this.#vocabulary = readVocabulary(db);
    this.#facts = facts;
    this.#vocabularyVersion = vocabulary;
    this.#options = {
      timeZone,
      locale,
      currentYear,
      writtenAt: instantToSql(now),
    };
  }

  get pending(): number {
    return this.#facts.pendingItems + this.#facts.pendingCollections;
  }

  reload(db: ZoteroDatabase): void {
    Object.assign(this.#facts, readFacts(db).facts);
  }

  *wave(
    db: ZoteroDatabase,
    records: LibraryRecords,
    { report = emptyReport() }: { report?: WaveReport } = {},
  ): Generator<void, WaveReport> {
    const { libraryID } = records;
    const collections = records.collections ?? [];
    const items = [
      ...new Map(
        (records.items ?? []).map((item) => [item.data.key, item]),
      ).values(),
    ];
    const options = {
      isGroup: libraryID !== USER_LIBRARY_ID,
      ...this.#options,
    };
    const normalized = normalize(
      { collections, items },
      this.#vocabulary,
      options,
    );
    const refused = new Set(normalized.problems.map((problem) => problem.key));
    if (normalized.problems.length > 0)
      yield* this.#skip(db, normalized.problems, { libraryID, report });
    const waiting = yield* this.#splitPending(db, items, {
      libraryID,
      report,
      refused,
    });
    const batch = waiting.size > 0 ? without(normalized, waiting) : normalized;
    if (batch.collections.length > 0)
      yield* this.#writeCollections(db, batch, { libraryID, report });
    if (batch.items.length > 0) {
      yield* this.#writeItems(db, batch, { libraryID, report });
      yield* this.#release(db, {
        libraryID,
        parents: batch.items.map((row) => row[0]),
        report,
      });
    }
    yield* this.#purgeTags(db);
    return report;
  }

  *#skip(
    db: ZoteroDatabase,
    problems: readonly ReplicaProblem[],
    { libraryID, report }: { libraryID: number; report: WaveReport },
  ): Generator<void> {
    yield* this.#forget(db, {
      libraryID,
      keys: problems.map((problem) => problem.key),
    });
    db.run(sql`insert or replace into replicaSkipped (libraryID, key, version, vocabularyVersion, reason)
      select ${libraryID}, value ->> 0, value ->> 1, ${this.#vocabularyVersion}, value ->> 2
      from json_each(${json(problems.map((p) => [p.key, p.version, p.reason]))})`);
    this.#facts.skipped += problems.length;
    report.skipped.push(...problems);
    yield;
  }

  *#forget(
    db: ZoteroDatabase,
    { libraryID, keys }: { libraryID: number; keys: readonly string[] },
  ): Generator<void> {
    const named = list(keys);
    if (this.#facts.pendingItems > 0) {
      this.#facts.pendingItems -= db.all(
        sql`delete from replicaPending where libraryID = ${libraryID} and objectType = 'item' and key in ${named} returning key`,
      ).length;
      yield;
    }
    if (this.#facts.skipped > 0) {
      this.#facts.skipped -= db.all(forgetSkipped(libraryID, named)).length;
      yield;
    }
  }

  *#splitPending(
    db: ZoteroDatabase,
    items: readonly WebApiItem[],
    {
      libraryID,
      report,
      refused,
    }: {
      libraryID: number;
      report: WaveReport;
      refused: ReadonlySet<string>;
    },
  ): Generator<void, ReadonlySet<string>> {
    const byKey = new Map(
      items
        .filter((item) => !refused.has(item.data.key))
        .map((item) => [item.data.key, item]),
    );
    const parents = new Set<string>();
    for (const { data } of byKey.values())
      if (
        typeof data.parentItem === "string" &&
        data.parentItem !== "" &&
        !byKey.has(data.parentItem)
      )
        parents.add(data.parentItem);
    if (parents.size === 0) return new Set();
    const missing = new Set(
      db
        .all<{ key: string }>(
          sql`select j.value as key from json_each(${json([...parents])}) as j
            where not exists (select 1 from items as p where p.libraryID = ${libraryID} and p.key = j.value)`,
        )
        .map((row) => row.key),
    );
    yield;
    if (missing.size === 0) return new Set();
    const waits = (item: WebApiItem, seen: Set<string>): boolean => {
      const parent = item.data.parentItem;
      if (
        typeof parent !== "string" ||
        parent === "" ||
        seen.has(item.data.key)
      )
        return false;
      seen.add(item.data.key);
      if (missing.has(parent)) return true;
      const inside = byKey.get(parent);
      return inside !== undefined && waits(inside, seen);
    };
    const pending = [...byKey.values()].filter((item) =>
      waits(item, new Set()),
    );
    if (pending.length === 0) return new Set();
    const waiting = new Set(pending.map((item) => item.data.key));
    yield* this.#forget(db, { libraryID, keys: [...waiting] });
    this.#facts.pendingItems += db.all(
      sql`insert into replicaPending (libraryID, objectType, key, parentKey, json)
        select ${libraryID}, 'item', value ->> 0, value ->> 1, value ->> 2 from json_each(${json(
          pending.map((item) => [
            item.data.key,
            item.data.parentItem,
            json(item),
          ]),
        )}) returning key`,
    ).length;
    yield;
    for (const item of pending)
      report.pending.push({
        objectType: "item",
        key: item.data.key,
        version: item.data.version,
        reason: "missingParent",
        detail: `parent item ${String(item.data.parentItem)} is not stored`,
      });
    return waiting;
  }

  *#release(
    db: ZoteroDatabase,
    {
      libraryID,
      parents,
      report,
    }: { libraryID: number; parents: readonly string[]; report: WaveReport },
  ): Generator<void> {
    const named = list(parents);
    while (this.#facts.pendingItems > 0) {
      const released = db
        .all<{ json: string }>(
          sql`delete from replicaPending where libraryID = ${libraryID} and objectType = 'item' and key in (
            select key from replicaPending where libraryID = ${libraryID} and objectType = 'item' and parentKey in ${named}
            limit ${WAVE_SIZE}) returning json`,
        )
        .map((row) => JSON.parse(row.json) as WebApiItem);
      yield;
      if (released.length === 0) return;
      this.#facts.pendingItems -= released.length;
      unreport(report, "item", new Set(released.map((item) => item.data.key)));
      yield* this.wave(db, { libraryID, items: released }, { report });
    }
  }

  *#writeCollections(
    db: ZoteroDatabase,
    batch: ReplicaBatch,
    { libraryID, report }: { libraryID: number; report: WaveReport },
  ): Generator<void> {
    const { writtenAt } = this.#options;
    const stored = new Map(
      db
        .all<{ key: string; id: number }>(
          sql`insert into collections (collectionName, parentCollectionID, clientDateModified, libraryID, key, version, synced)
            select value ->> 1, null, ${writtenAt}, ${libraryID}, value ->> 0, value ->> 2, 1
            from json_each(${json(batch.collections)}) where true
            on conflict (libraryID, key) do update set collectionName = excluded.collectionName,
              version = excluded.version, synced = 1
            returning key, collectionID as id`,
        )
        .map((row) => [row.key, Number(row.id)]),
    );
    yield;
    const existing = [...stored.values()].filter(
      (id) => id <= this.#facts.lastCollectionID,
    );
    this.#facts.lastCollectionID = Math.max(
      this.#facts.lastCollectionID,
      ...stored.values(),
    );
    if (existing.length > 0) {
      db.run(restoreCollections(list(existing)));
      yield;
    }
    const rows = batch.collections.map(([key, , , parentKey]) => [
      stored.get(key),
      parentKey,
    ]);
    db.run(sql`update collections set parentCollectionID = (
        select p.collectionID from collections as p where p.libraryID = ${libraryID} and p.key = j.value ->> 1)
      from json_each(${json(rows)}) as j where collections.collectionID = j.value ->> 0`);
    yield;
    const keys = batch.collections.map((row) => row[0]);
    if (this.#facts.pendingCollections > 0) {
      const cleared = db.all(
        sql`delete from replicaPending where libraryID = ${libraryID} and objectType = 'collection'
          and key in ${list(keys)} returning key`,
      ).length;
      this.#facts.pendingCollections -= cleared;
      yield;
    }
    if (batch.collections.some((row) => row[3] !== null)) {
      this.#parented.add(libraryID);
      const waiting = db.all<{ key: string; parentKey: string }>(
        sql`insert into replicaPending (libraryID, objectType, key, parentKey, json)
          select ${libraryID}, 'collection', j.value ->> 0, j.value ->> 3, null
          from json_each(${json(batch.collections)}) as j
          where j.value ->> 3 is not null and not exists (
            select 1 from collections as p where p.libraryID = ${libraryID} and p.key = j.value ->> 3)
          returning key, parentKey`,
      );
      yield;
      this.#facts.pendingCollections += waiting.length;
      for (const row of waiting) {
        const version = batch.collections.find((c) => c[0] === row.key)![2];
        report.pending.push({
          objectType: "collection",
          key: row.key,
          version,
          reason: "missingParent",
          detail: `parent collection ${row.parentKey} is not stored`,
        });
      }
    }
    const trashed = batch.collections
      .filter((row) => row[4] === 1)
      .map(([key]) => stored.get(key));
    if (trashed.length > 0) {
      db.run(sql`insert or replace into deletedCollections (collectionID, dateDeleted)
        select value, ${writtenAt} from json_each(${json(trashed)})`);
      yield;
    }
    while (this.#facts.pendingCollections > 0) {
      const resolved = db.all<{ key: string; parentKey: string }>(
        sql`delete from replicaPending where libraryID = ${libraryID} and objectType = 'collection' and key in (
          select key from replicaPending where libraryID = ${libraryID} and objectType = 'collection' and parentKey in ${list(keys)}
          limit ${WAVE_SIZE}) returning key, parentKey`,
      );
      yield;
      if (resolved.length === 0) break;
      this.#parented.add(libraryID);
      this.#facts.pendingCollections -= resolved.length;
      db.run(sql`update collections set parentCollectionID = (
          select p.collectionID from collections as p where p.libraryID = ${libraryID} and p.key = j.value ->> 1)
        from json_each(${json(resolved.map((row) => [row.key, row.parentKey]))}) as j
        where collections.collectionID = (select c.collectionID from collections as c
          where c.libraryID = ${libraryID} and c.key = j.value ->> 0)`);
      yield;
      unreport(report, "collection", new Set(resolved.map((row) => row.key)));
    }
    report.written += keys.length;
  }

  *closePass(
    db: ZoteroDatabase,
    libraryID: number,
    { report = emptyReport() }: { report?: WaveReport } = {},
  ): Generator<void, WaveReport> {
    if (!this.#parented.delete(libraryID) && this.mode === "delta")
      return report;
    const looped = db.all<{ key: string }>(
      sql`with recursive walk(start, node) as (
          select collectionID, parentCollectionID from collections
            where libraryID = ${libraryID} and parentCollectionID is not null
          union select w.start, p.parentCollectionID from walk as w join collections as p on p.collectionID = w.node
            where p.parentCollectionID is not null)
        insert or replace into replicaPending (libraryID, objectType, key, parentKey, json)
        select ${libraryID}, 'collection', c.key, p.key, null
        from collections as c join collections as p on p.collectionID = c.parentCollectionID
        where c.collectionID in (select start from walk where node = start)
          and not exists (select 1 from walk as w join collections as o on o.collectionID = w.node
            where w.start = c.collectionID and w.node != c.collectionID
              and (o.version > c.version or (o.version = c.version and o.key > c.key)))
        returning key`,
    );
    yield;
    if (looped.length === 0) return report;
    this.#facts.pendingCollections += looped.length;
    const cleared = db.all<{ key: string; version: number }>(
      sql`update collections set parentCollectionID = null
        where libraryID = ${libraryID} and key in ${list(looped.map((row) => row.key))}
        returning key, version`,
    );
    yield;
    for (const row of cleared)
      report.skipped.push({
        objectType: "collection",
        key: row.key,
        version: Number(row.version),
        reason: "parentCycle",
        detail: `collection ${row.key} is its own ancestor; it is stored at the top level`,
      });
    return report;
  }

  *#writeItems(
    db: ZoteroDatabase,
    batch: ReplicaBatch,
    { libraryID, report }: { libraryID: number; report: WaveReport },
  ): Generator<void> {
    const { writtenAt } = this.#options;
    const delta = this.mode === "delta";
    const { search } = this.#facts;
    const itemIDs = new Map(
      db
        .all<{ key: string; id: number }>(
          sql`insert into items (itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key, version, synced)
            select value ->> 1, value ->> 2, value ->> 3, value ->> 3, ${libraryID}, value ->> 0, value ->> 4, 1
            from json_each(${json(batch.items)}) where true
            on conflict (libraryID, key) do update set itemTypeID = excluded.itemTypeID, dateAdded = excluded.dateAdded,
              dateModified = excluded.dateModified, clientDateModified = excluded.clientDateModified,
              version = excluded.version, synced = 1
            returning key, itemID as id`,
        )
        .map((row) => [row.key, Number(row.id)]),
    );
    yield;
    const id = (key: string) => itemIDs.get(key)!;
    if (this.#facts.pendingItems > 0) {
      const cleared = db.all<{ key: string }>(
        sql`delete from replicaPending where libraryID = ${libraryID} and objectType = 'item'
          and key in ${list([...itemIDs.keys()])} returning key`,
      );
      this.#facts.pendingItems -= cleared.length;
      unreport(report, "item", new Set(cleared.map((row) => row.key)));
      yield;
    }
    const existing = [...itemIDs.values()].filter(
      (itemID) => itemID <= this.#facts.lastItemID,
    );
    this.#facts.lastItemID = Math.max(
      this.#facts.lastItemID,
      ...itemIDs.values(),
    );
    if (existing.length > 0) {
      const members = delta
        ? batch.members.map(([key, collection]) => [id(key), collection])
        : null;
      yield* this.#clearItems(db, existing, {
        libraryID,
        members,
        removing: false,
      });
    }
    if (batch.fields.length > 0) {
      const first = this.#facts.nextValueID;
      const rows = batch.fields
        .map(([key, fieldID, value]) => [id(key), fieldID, value])
        .sort((a, b) =>
          (a[0] as number) - (b[0] as number) !== 0
            ? (a[0] as number) - (b[0] as number)
            : (a[1] as number) - (b[1] as number),
        )
        .map((row, index) => [...row, first + index]);
      this.#facts.nextValueID += rows.length;
      const text = json(rows);
      db.run(sql`insert into itemDataValues (valueID, value)
        select value ->> 3, value ->> 2 from json_each(${text})`);
      yield;
      db.run(sql`insert into itemData (itemID, fieldID, valueID)
        select value ->> 0, value ->> 1, value ->> 3 from json_each(${text})`);
      yield;
    }
    if (batch.creators.length > 0) {
      const first = this.#facts.nextCreatorID;
      const text = json(
        batch.creators.map(([key, ...rest], index) => [
          id(key),
          ...rest,
          first + index,
        ]),
      );
      this.#facts.nextCreatorID += batch.creators.length;
      db.run(sql`insert into creators (creatorID, firstName, lastName, fieldMode)
        select value ->> 6, value ->> 1, value ->> 2, value ->> 3 from json_each(${text})`);
      yield;
      db.run(sql`insert into itemCreators (itemID, creatorID, creatorTypeID, orderIndex)
        select value ->> 0, value ->> 6, value ->> 4, value ->> 5 from json_each(${text})`);
      yield;
    }
    if (batch.tags.length > 0) {
      const text = json(batch.tags.map(([key, ...rest]) => [id(key), ...rest]));
      db.run(
        sql`insert or ignore into tags (name) select value ->> 1 from json_each(${text})`,
      );
      yield;
      db.run(sql`insert into itemTags (itemID, tagID, type)
        select j.value ->> 0, t.tagID, j.value ->> 2 from json_each(${text}) as j
        join tags as t on t.name = j.value ->> 1`);
      yield;
    }
    if (batch.relations.length > 0) {
      const text = json(
        batch.relations.map(([key, ...rest]) => [id(key), ...rest]),
      );
      db.run(
        sql`insert or ignore into relationPredicates (predicate) select value ->> 1 from json_each(${text})`,
      );
      yield;
      db.run(sql`insert into itemRelations (itemID, predicateID, object)
        select j.value ->> 0, p.predicateID, j.value ->> 2 from json_each(${text}) as j
        join relationPredicates as p on p.predicate = j.value ->> 1`);
      yield;
    }
    if (batch.members.length > 0) {
      const text = json(
        batch.members.map(([key, collection]) => [id(key), collection]),
      );
      if (delta) {
        db.run(sql`insert into collectionItems (collectionID, itemID, orderIndex)
          with m as materialized (
            select c.collectionID as collectionID, j.value ->> 0 as itemID, j.key as position
            from json_each(${text}) as j
            cross join collections as c on c.libraryID = ${libraryID} and c.key = j.value ->> 1
            where not exists (select 1 from collectionItems as x
              where x.collectionID = c.collectionID and x.itemID = j.value ->> 0)),
          base as materialized (
            select collectionID, (select coalesce(max(orderIndex) + 1, 0) from collectionItems as x
              where x.collectionID = m.collectionID) as start from m group by collectionID)
          select m.collectionID, m.itemID, base.start + row_number() over (partition by m.collectionID order by m.position) - 1
          from m join base using (collectionID)`);
      } else {
        db.run(sql`insert into replicaBuildMembers (itemID, collectionID)
          select j.value ->> 0, c.collectionID from json_each(${text}) as j
          cross join collections as c on c.libraryID = ${libraryID} and c.key = j.value ->> 1`);
      }
      yield;
    }
    const parentOf = sql`(select p.itemID from items as p where p.libraryID = ${libraryID} and p.key = j.value ->> 1)`;
    if (batch.notes.length > 0) {
      db.run(sql`insert into itemNotes (itemID, parentItemID, note, title)
        select j.value ->> 0, ${parentOf}, j.value ->> 2, j.value ->> 3
        from json_each(${json(batch.notes.map(([key, ...rest]) => [id(key), ...rest]))}) as j`);
      yield;
    }
    if (batch.attachments.length > 0) {
      const text = json(
        batch.attachments.map(([key, ...rest]) => [id(key), ...rest]),
      );
      db.run(sql`insert into itemAttachments (itemID, parentItemID, linkMode, contentType, charsetID, path, syncState, lastRead, storageModTime, storageHash)
        select j.value ->> 0, ${parentOf}, j.value ->> 2, j.value ->> 3,
          (select charsetID from charsets where charset = j.value ->> 4), j.value ->> 5, 0, j.value ->> 6, j.value ->> 7, j.value ->> 8
        from json_each(${text}) as j`);
      yield;
      if (batch.attachments.some((row) => row[9] !== null)) {
        db.run(sql`insert into replicaFileSizes (itemID, size)
          select j.value ->> 0, j.value ->> 9 from json_each(${text}) as j where j.value ->> 9 is not null`);
        yield;
      }
      if (delta && libraryID !== USER_LIBRARY_ID)
        for (const [key] of batch.attachments)
          this.#groupAttachments.add(id(key));
    }
    if (batch.annotations.length > 0) {
      db.run(sql`insert into itemAnnotations (itemID, parentItemID, type, authorName, text, comment, color, pageLabel, sortIndex, position, isExternal)
        select j.value ->> 0, ${parentOf}, j.value ->> 2, j.value ->> 3, j.value ->> 4, j.value ->> 5,
          j.value ->> 6, j.value ->> 7, j.value ->> 8, j.value ->> 9, 0
        from json_each(${json(batch.annotations.map(([key, ...rest]) => [id(key), ...rest]))}) as j`);
      yield;
    }
    if (batch.trash.length > 0) {
      db.run(sql`insert into deletedItems (itemID, dateDeleted)
        select value, ${writtenAt} from json_each(${json(batch.trash.map(id))})`);
      yield;
    }
    if (batch.users.length > 0) {
      db.run(sql`insert into users (userID, name) select value ->> 0, value ->> 1 from json_each(${json(batch.users)}) where true
        on conflict (userID) do update set name = excluded.name`);
      yield;
    }
    if (batch.groupItems.length > 0) {
      db.run(sql`insert into groupItems (itemID, createdByUserID, lastModifiedByUserID)
        select value ->> 0, value ->> 1, value ->> 2
        from json_each(${json(batch.groupItems.map(([key, ...rest]) => [id(key), ...rest]))})`);
      yield;
    }
    if (search && batch.search.length > 0) {
      const names = new Map<string, string[]>();
      if (batch.searchCreators.length > 0) {
        for (const { item, name } of db.all<{
          item: string;
          name: string | null;
        }>(sql`select value ->> 0 as item, zot_name(value ->> 1, value ->> 2, value ->> 3, value ->> 4) as name
            from json_each(${json(batch.searchCreators)}) order by key`)) {
          if (name === null) continue;
          const listed = names.get(item);
          if (listed) listed.push(name);
          else names.set(item, [name]);
        }
        yield;
      }
      const text = json(
        batch.search.map((row) => [
          ...row,
          id(row[0]),
          names.get(row[0])?.join("; ") ?? "",
        ]),
      );
      const venue = sql`concat_ws('; ', nullif(j.value ->> 3, ''), nullif(j.value ->> 4, ''))`;
      if (delta) {
        db.run(sql`insert into itemIndex (rowid, title, shortTitle, creators, venue, year)
          select j.value ->> 8, j.value ->> 1, j.value ->> 2, j.value ->> 9, ${venue}, zot_year(j.value ->> 5)
          from json_each(${text}) as j`);
        yield;
        db.run(sql`insert into itemIndexItems (itemID, libraryID, key, citationKey, modified, activity)
          select j.value ->> 8, ${libraryID}, j.value ->> 0, zot_fold(j.value ->> 6), j.value ->> 7, null
          from json_each(${text}) as j`);
        yield;
        if (delta)
          for (const row of batch.search) this.#affected.add(id(row[0]));
      } else {
        db.run(sql`insert or replace into replicaBuildSearch (itemID, libraryID, key, title, shortTitle, creators, venue, year, citationKey, modified)
          select j.value ->> 8, ${libraryID}, j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 9, ${venue},
            zot_year(j.value ->> 5), zot_fold(j.value ->> 6), j.value ->> 7
          from json_each(${text}) as j`);
        yield;
      }
    }
    if (delta && search) {
      for (const [key] of [
        ...batch.notes,
        ...batch.attachments,
        ...batch.annotations,
      ])
        this.#children.add(id(key));
    }
    if (this.#facts.units) {
      writeUnits(db, list([...itemIDs.values()]));
      yield;
    }
    if (this.#facts.skipped > 0) {
      this.#facts.skipped -= db.all(
        forgetSkipped(libraryID, list(batch.items.map((row) => row[0]))),
      ).length;
      yield;
    }
    report.written += batch.items.length;
  }

  *#clearItems(
    db: ZoteroDatabase,
    itemIDs: readonly number[],
    {
      libraryID,
      members,
      removing,
    }: {
      libraryID: number;
      members: readonly unknown[][] | null;
      removing: boolean;
    },
  ): Generator<void> {
    const delta = this.mode === "delta";
    const { search, staged } = this.#facts;
    const doomed = list(itemIDs);
    if (delta && search) {
      for (const id of parentsOf(db, itemIDs)) this.#affected.add(id);
      yield;
    }
    db.run(
      sql`delete from itemDataValues where valueID in (select valueID from itemData where itemID in ${doomed})`,
    );
    yield;
    db.run(sql`delete from itemData where itemID in ${doomed}`);
    yield;
    db.run(
      sql`delete from creators where creatorID in (select creatorID from itemCreators where itemID in ${doomed})`,
    );
    yield;
    db.run(sql`delete from itemCreators where itemID in ${doomed}`);
    yield;
    for (const tagID of ids(
      db.all<{ id: number }>(
        sql`delete from itemTags where itemID in ${doomed} returning tagID as id`,
      ),
    ))
      this.#tags.add(tagID);
    yield;
    for (const table of [
      "itemRelations",
      "itemNotes",
      "itemAttachments",
      "replicaFileSizes",
      "itemAnnotations",
      "deletedItems",
      "groupItems",
    ] as const) {
      db.run(
        sql`delete from ${sql.identifier(table)} where itemID in ${doomed}`,
      );
      yield;
    }
    if (delta) {
      if (members === null) {
        db.run(sql`delete from collectionItems where itemID in ${doomed}`);
      } else {
        db.run(sql`delete from collectionItems where itemID in ${doomed} and (collectionID, itemID) not in (
          select c.collectionID, j.value ->> 0 from json_each(${json(members)}) as j
          cross join collections as c on c.libraryID = ${libraryID} and c.key = j.value ->> 1)`);
      }
      yield;
      if (search) {
        db.run(sql`delete from itemIndex where rowid in ${doomed}`);
        yield;
        db.run(sql`delete from itemIndexItems where itemID in ${doomed}`);
        yield;
      }
    } else {
      db.run(sql`delete from replicaBuildMembers where itemID in ${doomed}`);
      yield;
    }
    if (delta ? staged : search) {
      db.run(sql`delete from replicaBuildSearch where itemID in ${doomed}`);
      yield;
    }
    if (removing) {
      db.run(sql`delete from items where itemID in ${doomed}`);
      yield;
    }
  }

  *remove(
    db: ZoteroDatabase,
    keys: LibraryKeys,
    { report = emptyReport() }: { report?: WaveReport } = {},
  ): Generator<void, WaveReport> {
    const { libraryID } = keys;
    const items = keys.items ?? [];
    if (items.length > 0) {
      const doomed = db.all<{ id: number; key: string }>(
        sql`with recursive doomed(itemID) as (
          select itemID from items where libraryID = ${libraryID} and key in ${list(items)}
          union select child.itemID from itemAttachments as child join doomed on child.parentItemID = doomed.itemID
          union select child.itemID from itemNotes as child join doomed on child.parentItemID = doomed.itemID
          union select child.itemID from itemAnnotations as child join doomed on child.parentItemID = doomed.itemID
        ) select d.itemID as id, i.key as key from doomed as d join items as i using (itemID)`,
      );
      yield;
      let marked = false;
      for (const slice of waves(doomed)) {
        if (
          !marked &&
          (this.#facts.pendingItems > 0 || this.#facts.skipped > 0)
        ) {
          const named = list(slice.map((row) => row.key));
          marked =
            db.get(
              sql`select 1 from replicaPending where libraryID = ${libraryID} and objectType = 'item' and key in ${named}
                union all select 1 from replicaSkipped where libraryID = ${libraryID} and key in ${named} limit 1`,
            ) !== undefined;
          yield;
          if (marked) {
            db.run(
              sql`insert or ignore into replicaSyncMeta (key, value) values (${compareKey(libraryID)}, 1)`,
            );
            yield;
          }
        }
        yield* this.#clearItems(db, ids(slice), {
          libraryID,
          members: null,
          removing: true,
        });
        if (this.#facts.units) {
          writeUnits(db, list(ids(slice)));
          yield;
        }
        yield* this.#purgeTags(db);
      }
      for (const id of ids(doomed)) this.#affected.delete(id);
      const named = new Set(items);
      report.removed += doomed.filter((row) => named.has(row.key)).length;
      yield* this.#forget(db, { libraryID, keys: items });
    }
    const collections = keys.collections ?? [];
    if (collections.length > 0) {
      const doomed = db.all<{ id: number; key: string }>(
        sql`with recursive doomed(collectionID) as (
          select collectionID from collections where libraryID = ${libraryID} and key in ${list(collections)}
          union select child.collectionID from collections as child join doomed on child.parentCollectionID = doomed.collectionID
        ) select d.collectionID as id, c.key as key from doomed as d join collections as c using (collectionID)`,
      );
      yield;
      for (const slice of waves(ids(doomed))) {
        const gone = list(slice);
        if (this.mode === "delta")
          db.run(
            sql`delete from collectionItems where collectionID in ${gone}`,
          );
        else
          db.run(
            sql`delete from replicaBuildMembers where collectionID in ${gone}`,
          );
        yield;
        db.run(restoreCollections(gone));
        yield;
        db.run(sql`delete from collections where collectionID in ${gone}`);
        yield;
      }
      const named = new Set(collections);
      report.removed += doomed.filter((row) => named.has(row.key)).length;
      const waiting = list(collections);
      while (this.#facts.pendingCollections > 0) {
        db.run(
          sql`delete from replicaPending where libraryID = ${libraryID} and objectType = 'collection' and key in (
            select key from replicaPending where libraryID = ${libraryID} and objectType = 'collection'
              and (key in ${waiting} or parentKey in ${waiting}) limit ${WAVE_SIZE})`,
        );
        const cleared = changedRows(db);
        yield;
        if (cleared === 0) break;
        this.#facts.pendingCollections -= cleared;
      }
    }
    return report;
  }

  *#purgeTags(db: ZoteroDatabase): Generator<void> {
    for (const slice of waves([...this.#tags])) {
      db.run(sql`delete from tags where tagID in ${list(slice)}
        and not exists (select 1 from itemTags as t where t.tagID = tags.tagID)`);
      yield;
    }
    this.#tags.clear();
  }

  *finish(db: ZoteroDatabase): Generator<void, number[]> {
    const attachments = [...this.#groupAttachments];
    this.#groupAttachments.clear();
    if (this.mode !== "delta" || !this.#facts.search) return attachments;
    for (const children of waves([...this.#children])) {
      for (const id of parentsOf(db, children)) this.#affected.add(id);
      yield;
    }
    this.#children.clear();
    yield* refreshActivity(db, [...this.#affected]);
    this.#affected.clear();
    return attachments;
  }
}

export function drain<R>(steps: Generator<unknown, R>): R {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}
