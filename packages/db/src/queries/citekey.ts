import type { ZoteroDatabase } from "#client/database.ts";

import { citekeyWindow } from "./sql/citekeyWindow.sql";
import { lastItemID } from "./sql/lastItemID.sql";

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

export function getLastItemID(db: ZoteroDatabase): number {
  return db.get(lastItemID())!.itemID;
}
