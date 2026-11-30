import type { ZoteroDatabase } from "#client/database.ts";

import type { QueryRow } from "./_shared.ts";
import { defineQuery } from "./_shared.ts";

export const collectionNodesByLibraryQuery = defineQuery<{
  libraryID: number;
}>()((db, { placeholder }) =>
  db.query.collections.findMany({
    where: {
      libraryID: placeholder("libraryID"),
      deletedCollection: false,
    },
    columns: {
      collectionID: true,
      collectionName: true,
      parentCollectionID: true,
      key: true,
    },
  }),
);

export type CollectionNode = QueryRow<typeof collectionNodesByLibraryQuery>;

export function getCollectionNodesByLibrary(
  db: ZoteroDatabase,
  libraryID: number,
): CollectionNode[] {
  return collectionNodesByLibraryQuery.prepared(db).all({ libraryID });
}
