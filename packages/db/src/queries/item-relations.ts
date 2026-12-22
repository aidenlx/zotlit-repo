import type { ZoteroDatabase } from "#client/database.ts";

import { relatedObjects } from "./sql/queries.gen.ts";

import { parseItemUri } from "#lib/zt-note-mark.ts";

export function getRelatedKeysByItemID(
  db: ZoteroDatabase,
  itemID: number,
): string[] {
  return db.all(relatedObjects({ itemID })).flatMap((row) => {
    const ref = parseItemUri(row.object);
    return ref ? [ref.key] : [];
  });
}
