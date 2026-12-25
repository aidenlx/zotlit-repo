import type { ZoteroDatabase } from "#client/database.ts";
import type { TextIndex } from "#search/text-index.ts";

import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";
import type { Item as WebApiItem } from "@zotlit/zotero-api";
import { instantToSql } from "@zotlit/zotero-compat";

import type {
  ReplicaBatch,
  ReplicaProblem,
  ReplicaRecords,
} from "./normalize.ts";
import { normalize } from "./normalize.ts";
import { absentParents } from "./sql/absentParents.sql";
import { clearCollectionParents } from "./sql/clearCollectionParents.sql";
import { collectionsToRemove } from "./sql/collectionsToRemove.sql";
import { deleteCollections } from "./sql/deleteCollections.sql";
import { deleteCreators } from "./sql/deleteCreators.sql";
import { deleteItemTags } from "./sql/deleteItemTags.sql";
import { deleteMembersOf } from "./sql/deleteMembersOf.sql";
import { deleteOtherMembers } from "./sql/deleteOtherMembers.sql";
import { deletePendingUnder } from "./sql/deletePendingUnder.sql";
import { deleteStagedMembersOf } from "./sql/deleteStagedMembersOf.sql";
import { deleteUnusedTags } from "./sql/deleteUnusedTags.sql";
import { deleteValues } from "./sql/deleteValues.sql";
import { forgetPending } from "./sql/forgetPending.sql";
import { forgetSkipped } from "./sql/forgetSkipped.sql";
import { itemsToRemove } from "./sql/itemsToRemove.sql";
import { joinReleasedCollections } from "./sql/joinReleasedCollections.sql";
import { parentsOfItems } from "./sql/parentsOfItems.sql";
import { releaseCollections } from "./sql/releaseCollections.sql";
import { releaseItems } from "./sql/releaseItems.sql";
import { restoreCollections } from "./sql/restoreCollections.sql";
import { retainedItem } from "./sql/retainedItem.sql";
import { stageMembers } from "./sql/stageMembers.sql";
import { trashCollections } from "./sql/trashCollections.sql";
import { trashItems } from "./sql/trashItems.sql";
import { writeAnnotations } from "./sql/writeAnnotations.sql";
import { writeAttachments } from "./sql/writeAttachments.sql";
import { writeCollectionParents } from "./sql/writeCollectionParents.sql";
import { writeCollections } from "./sql/writeCollections.sql";
import { writeCreators } from "./sql/writeCreators.sql";
import { writeFileSizes } from "./sql/writeFileSizes.sql";
import { writeGroupItems } from "./sql/writeGroupItems.sql";
import { writeItemCreators } from "./sql/writeItemCreators.sql";
import { writeItemData } from "./sql/writeItemData.sql";
import { writeItems } from "./sql/writeItems.sql";
import { writeItemTags } from "./sql/writeItemTags.sql";
import { writeLoopedCollections } from "./sql/writeLoopedCollections.sql";
import { writeMembers } from "./sql/writeMembers.sql";
import { writeNotes } from "./sql/writeNotes.sql";
import { writePendingCollections } from "./sql/writePendingCollections.sql";
import { writePendingItems } from "./sql/writePendingItems.sql";
import { writePredicates } from "./sql/writePredicates.sql";
import { writeRelations } from "./sql/writeRelations.sql";
import { writerFacts } from "./sql/writerFacts.sql";
import { writeSkipped } from "./sql/writeSkipped.sql";
import { writeSyncMeta } from "./sql/writeSyncMeta.sql";
import { writeTags } from "./sql/writeTags.sql";
import { writeUsers } from "./sql/writeUsers.sql";
import { writeValues } from "./sql/writeValues.sql";
import type { ReplicaVocabulary } from "./vocabulary.ts";
import { readVocabulary } from "./vocabulary.ts";
import { WAVE_SIZE, waves } from "./wave.ts";

import { USER_LIBRARY_ID } from "#lib/constants.ts";
import { zoteroActivity } from "#queries/index-items.ts";
import {
  deleteTexts,
  insertTexts,
  PAPER_TEXTS,
  PAPER_WORDS,
} from "#search/text-index.ts";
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

const ids = (rows: readonly { readonly id: number }[]) =>
  rows.map(({ id }) => id);
export const json = (value: unknown): string => JSON.stringify(value);
export const list = (values: readonly unknown[]) =>
  sql`(select value from json_each(${json(values)}))`;

const changesOf = (db: ZoteroDatabase, statement: Sql) =>
  Number(db.run(statement).changes);

export function* repeatUntilUnchanged(
  db: ZoteroDatabase,
  statement: Sql,
): Generator<void> {
  for (;;) {
    const changed = changesOf(db, statement);
    yield;
    if (changed === 0) return;
  }
}

const ACTIVITY = zoteroActivity(sql.raw("i"));

const parentsOf = (db: ZoteroDatabase, childIDs: readonly number[]) =>
  ids(db.all(parentsOfItems({ itemIDs: json(childIDs) })));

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
  papers: TextIndex;
  staged: boolean;
  units: boolean;
}

function readFacts(db: ZoteroDatabase) {
  const { foreignKeys, vocabulary, hasEnds, ...facts } = db.get(writerFacts())!;
  if (foreignKeys !== 0) {
    throw new Error(
      "The replica writer needs a connection with foreign keys off; open it with pragma foreign_keys = off",
    );
  }
  return {
    facts: {
      ...facts,
      search: facts.search === 1,
      papers: hasEnds === 1 ? PAPER_TEXTS : PAPER_WORDS,
      staged: facts.staged === 1,
      units: facts.units === 1 && changesWriteUnits(db),
    } satisfies WriterFacts,
    vocabulary: vocabulary ?? 0,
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
    db.run(
      writeSkipped({
        libraryID,
        vocabularyVersion: this.#vocabularyVersion,
        rows: json(problems.map((p) => [p.key, p.version, p.reason])),
      }),
    );
    this.#facts.skipped += problems.length;
    report.skipped.push(...problems);
    yield;
  }

  *#forget(
    db: ZoteroDatabase,
    { libraryID, keys }: { libraryID: number; keys: readonly string[] },
  ): Generator<void> {
    const named = { libraryID, keys: json(keys) };
    if (this.#facts.pendingItems > 0) {
      this.#facts.pendingItems -= db.all(
        forgetPending({ ...named, objectType: "item" }),
      ).length;
      yield;
    }
    if (this.#facts.skipped > 0) {
      this.#facts.skipped -= changesOf(db, forgetSkipped(named));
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
        .all(absentParents({ libraryID, keys: json([...parents]) }))
        .map((row) => row.key as string),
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
    db.run(
      writePendingItems({
        libraryID,
        rows: json(
          pending.map((item) => [
            item.data.key,
            item.data.parentItem,
            json(item),
          ]),
        ),
      }),
    );
    this.#facts.pendingItems += pending.length;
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
    const named = json(parents);
    while (this.#facts.pendingItems > 0) {
      const released = db
        .all(releaseItems({ libraryID, parents: named, limit: WAVE_SIZE }))
        .map((row) => JSON.parse(row.json!) as WebApiItem);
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
        .all(
          writeCollections({
            libraryID,
            writtenAt,
            rows: json(batch.collections),
          }),
        )
        .map((row) => [row.key, row.id]),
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
      db.run(restoreCollections({ collectionIDs: json(existing) }));
      yield;
    }
    const rows = batch.collections.map(([key, , , parentKey]) => [
      stored.get(key),
      parentKey,
    ]);
    db.run(writeCollectionParents({ libraryID, rows: json(rows) }));
    yield;
    const keys = json(batch.collections.map((row) => row[0]));
    if (this.#facts.pendingCollections > 0) {
      this.#facts.pendingCollections -= db.all(
        forgetPending({ libraryID, objectType: "collection", keys }),
      ).length;
      yield;
    }
    if (batch.collections.some((row) => row[3] !== null)) {
      this.#parented.add(libraryID);
      const waiting = db.all(
        writePendingCollections({ libraryID, rows: json(batch.collections) }),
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
      db.run(trashCollections({ writtenAt, collectionIDs: json(trashed) }));
      yield;
    }
    while (this.#facts.pendingCollections > 0) {
      const resolved = db.all(
        releaseCollections({ libraryID, parents: keys, limit: WAVE_SIZE }),
      );
      yield;
      if (resolved.length === 0) break;
      this.#parented.add(libraryID);
      this.#facts.pendingCollections -= resolved.length;
      db.run(
        joinReleasedCollections({
          libraryID,
          rows: json(resolved.map((row) => [row.key, row.parentKey])),
        }),
      );
      yield;
      unreport(report, "collection", new Set(resolved.map((row) => row.key)));
    }
    report.written += batch.collections.length;
  }

  *closePass(
    db: ZoteroDatabase,
    libraryID: number,
    { report = emptyReport() }: { report?: WaveReport } = {},
  ): Generator<void, WaveReport> {
    if (!this.#parented.delete(libraryID) && this.mode === "delta")
      return report;
    const looped = db.all(writeLoopedCollections({ libraryID }));
    yield;
    if (looped.length === 0) return report;
    this.#facts.pendingCollections += looped.length;
    const cleared = db.all(
      clearCollectionParents({
        libraryID,
        keys: json(looped.map((row) => row.key)),
      }),
    );
    yield;
    for (const row of cleared)
      report.skipped.push({
        objectType: "collection",
        key: row.key,
        version: row.version,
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
    const { search, papers } = this.#facts;
    const itemIDs = new Map(
      db
        .all(writeItems({ libraryID, rows: json(batch.items) }))
        .map((row) => [row.key, row.id]),
    );
    yield;
    const id = (key: string) => itemIDs.get(key)!;
    const byID = (rows: readonly (readonly [string, ...unknown[]])[]) =>
      json(rows.map(([key, ...rest]) => [id(key), ...rest]));
    if (this.#facts.pendingItems > 0) {
      const cleared = db.all(
        forgetPending({
          libraryID,
          objectType: "item",
          keys: json([...itemIDs.keys()]),
        }),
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
      const members = delta ? byID(batch.members) : null;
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
      db.run(writeValues({ rows: text }));
      yield;
      db.run(writeItemData({ rows: text }));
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
      db.run(writeCreators({ rows: text }));
      yield;
      db.run(writeItemCreators({ rows: text }));
      yield;
    }
    if (batch.tags.length > 0) {
      const rows = byID(batch.tags);
      db.run(writeTags({ rows }));
      yield;
      db.run(writeItemTags({ rows }));
      yield;
    }
    if (batch.relations.length > 0) {
      const rows = byID(batch.relations);
      db.run(writePredicates({ rows }));
      yield;
      db.run(writeRelations({ rows }));
      yield;
    }
    if (batch.members.length > 0) {
      const write = delta ? writeMembers : stageMembers;
      db.run(write({ libraryID, rows: byID(batch.members) }));
      yield;
    }
    if (batch.notes.length > 0) {
      db.run(writeNotes({ libraryID, rows: byID(batch.notes) }));
      yield;
    }
    if (batch.attachments.length > 0) {
      const rows = byID(batch.attachments);
      db.run(writeAttachments({ libraryID, rows }));
      yield;
      if (batch.attachments.some((row) => row[9] !== null)) {
        db.run(writeFileSizes({ rows }));
        yield;
      }
      if (delta && libraryID !== USER_LIBRARY_ID)
        for (const [key] of batch.attachments)
          this.#groupAttachments.add(id(key));
    }
    if (batch.annotations.length > 0) {
      db.run(writeAnnotations({ libraryID, rows: byID(batch.annotations) }));
      yield;
    }
    if (batch.trash.length > 0) {
      db.run(trashItems({ writtenAt, itemIDs: json(batch.trash.map(id)) }));
      yield;
    }
    if (batch.users.length > 0) {
      db.run(writeUsers({ rows: json(batch.users) }));
      yield;
    }
    if (batch.groupItems.length > 0) {
      db.run(writeGroupItems({ rows: byID(batch.groupItems) }));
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
        insertTexts(
          db,
          papers,
          sql`select j.value ->> 8, j.value ->> 1, j.value ->> 2, j.value ->> 9, ${venue}, zot_year(j.value ->> 5)
          from json_each(${text}) as j`,
        );
        yield;
        db.run(sql`insert into itemIndexItems (itemID, libraryID, key, citationKey, modified, activity)
          select j.value ->> 8, ${libraryID}, j.value ->> 0, zot_fold(j.value ->> 6), j.value ->> 7, null
          from json_each(${text}) as j`);
        yield;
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
      writeUnits(db, list([...itemIDs.values()].toSorted((a, b) => a - b)));
      yield;
    }
    if (this.#facts.skipped > 0) {
      this.#facts.skipped -= changesOf(
        db,
        forgetSkipped({
          libraryID,
          keys: json(batch.items.map((row) => row[0])),
        }),
      );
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
      members: string | null;
      removing: boolean;
    },
  ): Generator<void> {
    const delta = this.mode === "delta";
    const { search, papers, staged } = this.#facts;
    const doomed = { itemIDs: json(itemIDs) };
    const clear = (table: string) =>
      db.run(
        sql`delete from ${sql.identifier(table)} where itemID in (select value from json_each(${doomed.itemIDs}))`,
      );
    if (delta && search) {
      for (const id of parentsOf(db, itemIDs)) this.#affected.add(id);
      yield;
    }
    db.run(deleteValues(doomed));
    yield;
    clear("itemData");
    yield;
    db.run(deleteCreators(doomed));
    yield;
    clear("itemCreators");
    yield;
    for (const { tagID } of db.all(deleteItemTags(doomed)))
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
    ]) {
      clear(table);
      yield;
    }
    if (delta) {
      if (members === null) clear("collectionItems");
      else
        db.run(
          deleteOtherMembers({ ...doomed, libraryID, keptMembers: members }),
        );
      yield;
      if (search) {
        deleteTexts(db, papers, list(itemIDs));
        yield;
        clear("itemIndexItems");
        yield;
      }
    } else {
      clear("replicaBuildMembers");
      yield;
    }
    if (delta ? staged : search) {
      clear("replicaBuildSearch");
      yield;
    }
    if (removing) {
      clear("items");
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
      const doomed = db.all(itemsToRemove({ libraryID, keys: json(items) }));
      yield;
      let marked = false;
      for (const slice of waves(doomed)) {
        if (
          !marked &&
          (this.#facts.pendingItems > 0 || this.#facts.skipped > 0)
        ) {
          marked =
            db.get(
              retainedItem({
                libraryID,
                keys: json(slice.map((row) => row.key)),
              }),
            ) !== undefined;
          yield;
          if (marked) {
            db.run(writeSyncMeta({ key: compareKey(libraryID), value: "1" }));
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
      const doomed = db.all(
        collectionsToRemove({ libraryID, keys: json(collections) }),
      );
      yield;
      const deleteMembers =
        this.mode === "delta" ? deleteMembersOf : deleteStagedMembersOf;
      for (const slice of waves(ids(doomed))) {
        const gone = { collectionIDs: json(slice) };
        db.run(deleteMembers(gone));
        yield;
        db.run(restoreCollections(gone));
        yield;
        db.run(deleteCollections(gone));
        yield;
      }
      const named = new Set(collections);
      report.removed += doomed.filter((row) => named.has(row.key)).length;
      const waiting = deletePendingUnder({
        libraryID,
        keys: json(collections),
        limit: WAVE_SIZE,
      });
      while (this.#facts.pendingCollections > 0) {
        const cleared = changesOf(db, waiting);
        yield;
        if (cleared === 0) break;
        this.#facts.pendingCollections -= cleared;
      }
    }
    return report;
  }

  *#purgeTags(db: ZoteroDatabase): Generator<void> {
    for (const slice of waves([...this.#tags])) {
      db.run(deleteUnusedTags({ tagIDs: json(slice) }));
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
