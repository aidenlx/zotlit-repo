import type { ZoteroDatabase } from "#client/database.ts";

import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { readByKeys } from "./_shared.ts";
import type { ChildNotesRow, NotesRow } from "./sql/queries.gen.ts";
import { childNotes, notes } from "./sql/queries.gen.ts";

import { readTimestamp } from "#lib/zt-timestamp.ts";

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

function toChildNote(row: ChildNotesRow): ChildNote {
  const { trashed: _, ...note } = row;
  return {
    ...note,
    indexedKey: formatIndexedKey(row.key, row.groupID),
    dateModified: readTimestamp(row.dateModified),
  };
}

function toNote(row: NotesRow): Note {
  return {
    ...row,
    indexedKey: formatIndexedKey(row.key, row.groupID),
    dateAdded: readTimestamp(row.dateAdded),
    dateModified: readTimestamp(row.dateModified),
  };
}

export function getChildNotes(
  db: ZoteroDatabase,
  parentItemID: number,
): ChildNote[] {
  return getChildNotesByParentIDs(db, [parentItemID]);
}

export function getNoteByKey(
  db: ZoteroDatabase,
  noteKey: string,
  { libraryID }: { libraryID: number },
): Note | null {
  return getNotesByKey(db, libraryID, [noteKey])[0] ?? null;
}

export function getNotesByKey(
  db: ZoteroDatabase,
  libraryID: number,
  keys: readonly string[],
): Note[] {
  return readByKeys(db, keys, {
    statement: (list) => notes({ libraryID, keys: list }),
    keyOf: (row) => row.key,
  }).map(toNote);
}

export interface NoteRef {
  note: ChildNote;
  trashed: boolean;
}

export function getNoteRefsByItemIDs(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): Map<number, NoteRef> {
  const ordered = itemIDs.toSorted((a, b) => a - b);
  const rows = readByKeys(db, ordered, {
    statement: (list) => childNotes({ parentItemIDs: "[]", itemIDs: list }),
    keyOf: (row) => row.itemID,
  });
  return new Map(
    rows.map((row) => [
      row.itemID,
      { note: toChildNote(row), trashed: row.trashed !== 0 },
    ]),
  );
}

export function getChildNotesByParentIDs(
  db: ZoteroDatabase,
  parentItemIDs: readonly number[],
): ChildNote[] {
  return readByKeys(db, parentItemIDs, {
    statement: (list) => childNotes({ parentItemIDs: list, itemIDs: "[]" }),
    keyOf: (row) => row.parentItemID!,
  })
    .filter((row) => row.trashed === 0)
    .map(toChildNote);
}
