import type { ZoteroDatabase } from "#client/database.ts";

import type { CollectionNodesRow } from "./sql/queries.gen.ts";
import { collectionNodes } from "./sql/queries.gen.ts";

export type CollectionNode = CollectionNodesRow;

export function getCollectionNodesByLibrary(
  db: ZoteroDatabase,
  libraryID: number,
): CollectionNode[] {
  return db.all(collectionNodes({ libraryID }));
}
