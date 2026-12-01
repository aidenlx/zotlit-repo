import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { FindManyOptions, QueryRow } from "./_shared.ts";
import { defineQuery, defineKeyedQuery, itemIDOfKey } from "./_shared.ts";
import { libraryGroupID } from "./libraries.ts";

export interface ChildNote {
  groupID: number | null;
  itemID: number;
  libraryID: number;
  key: string;
  indexedKey: string;
  parentItemID: number | null;
  title: string | null;
  dateModified: Temporal.Instant;
}

export interface Note extends ChildNote {
  note: string | null;
  dateAdded: Temporal.Instant;
}

const childNotesQuery = defineQuery<{ parentItemID: number }>()(
  (db, { placeholder }) =>
    db.query.itemNotes.findMany({
      columns: { title: true, itemID: true, parentItemID: true },
      with: {
        item: {
          columns: { key: true, libraryID: true, dateModified: true },
          extras: { groupID: (item) => libraryGroupID(item.libraryID) },
        },
      },
      where: {
        parentItemID: placeholder("parentItemID"),
        item: { deletedItem: false },
      },
      orderBy: { itemID: "asc" },
    }),
);

const noteOptions = {
  columns: { title: true, note: true, itemID: true, parentItemID: true },
  with: {
    item: {
      columns: {
        key: true,
        dateAdded: true,
        dateModified: true,
        libraryID: true,
      },
      extras: { groupID: (item) => libraryGroupID(item.libraryID) },
    },
  },
} satisfies FindManyOptions<"itemNotes">;

const noteByKeyQuery = defineQuery<{ libraryID: number; key: string }>()(
  (db, { placeholder }) =>
    db.query.itemNotes.findMany({
      where: {
        RAW: (note) =>
          itemIDOfKey(
            note.itemID,
            placeholder("libraryID"),
            sql`= ${placeholder("key")}`,
          ),
        item: { deletedItem: false },
      },
      ...noteOptions,
    }),
);

type ChildNoteRow = QueryRow<typeof childNotesQuery>;
type NoteRow = QueryRow<typeof noteByKeyQuery>;

function toChildNote(row: ChildNoteRow): ChildNote {
  const { groupID } = row.item;
  return {
    itemID: row.itemID,
    libraryID: row.item.libraryID,
    groupID,
    parentItemID: row.parentItemID,
    key: row.item.key,
    indexedKey: formatIndexedKey(row.item.key, groupID),
    title: row.title,
    dateModified: row.item.dateModified,
  };
}

function toNote(row: NoteRow): Note {
  const { groupID } = row.item;
  return {
    itemID: row.itemID,
    libraryID: row.item.libraryID,
    groupID,
    parentItemID: row.parentItemID,
    key: row.item.key,
    indexedKey: formatIndexedKey(row.item.key, groupID),
    title: row.title,
    note: row.note,
    dateAdded: row.item.dateAdded,
    dateModified: row.item.dateModified,
  };
}

export function getChildNotes(
  db: ZoteroDatabase,
  parentItemID: number,
): ChildNote[] {
  return childNotesQuery
    .prepared(db)
    .all({ parentItemID })
    .map((row) => toChildNote(row));
}

export function getNoteByKey(
  db: ZoteroDatabase,
  noteKey: string,
  opts: { libraryID: number },
): Note | null {
  const row = noteByKeyQuery
    .prepared(db)
    .all({ libraryID: opts.libraryID, key: noteKey })[0];
  return row ? toNote(row) : null;
}

const notesByKeysQuery = defineKeyedQuery<string, { libraryID: number }>()(
  (db, { placeholder, containsItemKey }) =>
    db.query.itemNotes.findMany({
      where: {
        RAW: (note) => containsItemKey(note.itemID, placeholder("libraryID")),
        item: { deletedItem: false },
      },
      ...noteOptions,
    }),
  { keyOf: (row) => row.item.key },
);

export function getNotesByKey(
  db: ZoteroDatabase,
  libraryID: number,
  keys: readonly string[],
): Note[] {
  if (keys.length === 0) return [];
  return notesByKeysQuery(db, keys, { params: { libraryID } }).map((row) =>
    toNote(row),
  );
}

export interface NoteRef {
  note: ChildNote;
  trashed: boolean;
}

const noteRefsByItemIdsQuery = defineKeyedQuery<number>()(
  (db, { contains }) =>
    db.query.itemNotes.findMany({
      columns: { title: true, itemID: true, parentItemID: true },
      with: {
        item: {
          columns: { key: true, libraryID: true, dateModified: true },
          extras: { groupID: (item) => libraryGroupID(item.libraryID) },
          with: { deletedItem: { columns: { itemID: true } } },
        },
      },
      where: { RAW: (note) => contains(note.itemID) },
      orderBy: { itemID: "asc" },
    }),
  { keyOf: (row) => row.itemID },
);

export function getNoteRefsByItemIDs(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): Map<number, NoteRef> {
  const refs = new Map<number, NoteRef>();
  if (itemIDs.length === 0) return refs;
  for (const row of noteRefsByItemIdsQuery(
    db,
    [...new Set(itemIDs)].toSorted((a, b) => a - b),
  )) {
    refs.set(row.itemID, {
      note: toChildNote(row),
      trashed: row.item.deletedItem !== null,
    });
  }
  return refs;
}

const childNotesByParentsQuery = defineKeyedQuery<number>()(
  (db, { contains }) =>
    db.query.itemNotes.findMany({
      columns: { title: true, itemID: true, parentItemID: true },
      with: {
        item: {
          columns: { key: true, libraryID: true, dateModified: true },
          extras: { groupID: (item) => libraryGroupID(item.libraryID) },
        },
      },
      where: {
        RAW: (note) => contains(note.parentItemID),
        item: { deletedItem: false },
      },
      orderBy: { itemID: "asc" },
    }),
  { keyOf: (row) => row.parentItemID! },
);

export function getChildNotesByParentIDs(
  db: ZoteroDatabase,
  parentItemIDs: readonly number[],
): ChildNote[] {
  if (parentItemIDs.length === 0) return [];
  return childNotesByParentsQuery(db, parentItemIDs).map((row) =>
    toChildNote(row),
  );
}
