import type { ZoteroDatabase } from "#client/database.ts";

import type { CollectionNodesRow } from "./sql/collectionNodes.sql";
import { collectionNodes } from "./sql/collectionNodes.sql";

export type CollectionNode = CollectionNodesRow;

export function getCollectionNodesByLibrary(
  db: ZoteroDatabase,
  libraryID: number,
): CollectionNode[] {
  return db.all(collectionNodes({ libraryID }));
}
