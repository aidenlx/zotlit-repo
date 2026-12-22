import type { ZoteroDatabase } from "#client/database.ts";

import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { fieldText } from "./_shared.ts";
import {
  citekeyByItemKey,
  citekeysByLibrary,
  citekeyWindow,
  itemIDByCitekey,
  lastItemID,
} from "./sql/queries.gen.ts";

export function getItemIDByCitekey(
  db: ZoteroDatabase,
  libraryID: number,
  citekey: string,
): number | null {
  return db.get(itemIDByCitekey({ libraryID, citekey }))?.itemID ?? null;
}

export function getCitekeyByItemKey(
  db: ZoteroDatabase,
  libraryID: number,
  key: string,
): string | null {
  const row = db.get(citekeyByItemKey({ libraryID, key }));
  return row ? fieldText(row.citekey) : null;
}

export interface CitekeyRow {
  itemID: number;
  libraryID: number;
  key: string;
  citekey: string;
}

export interface LibraryCitekey extends CitekeyRow {
  indexedKey: string;
}

export function getCitekeyWindow(
  db: ZoteroDatabase,
  window: { afterItemID: number; throughItemID: number },
): CitekeyRow[] {
  return db
    .all(citekeyWindow(window))
    .map((row) => ({ ...row, citekey: String(row.citekey) }));
}

export function getCitekeysByLibrary(
  db: ZoteroDatabase,
  libraryID: number,
): LibraryCitekey[] {
  return db
    .all(citekeysByLibrary({ libraryID }))
    .map(({ groupID, ...row }) => ({
      ...row,
      indexedKey: formatIndexedKey(row.key, groupID),
      citekey: String(row.citekey),
    }));
}

export function getLastItemID(db: ZoteroDatabase): number {
  return db.get(lastItemID())!.itemID;
}
