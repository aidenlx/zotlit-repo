import type { ZoteroDatabase } from "#client/database.ts";

import { collectionID } from "./sql/collectionID.sql";
import { indexedItemIDsByCollection } from "./sql/indexedItemIDsByCollection.sql";
import { noteItemIDsByCollection } from "./sql/noteItemIDsByCollection.sql";
import { noteItemIDsByLibrary } from "./sql/noteItemIDsByLibrary.sql";

interface CollectionScope {
  libraryID: number;
  collectionKey: string;
}

export function getCollectionIDByKey(
  db: ZoteroDatabase,
  scope: CollectionScope,
): number | undefined {
  return db.get(collectionID(scope))?.collectionID;
}

export function getIndexedItemIDsByCollection(
  db: ZoteroDatabase,
  scope: CollectionScope,
): number[] {
  return db.all(indexedItemIDsByCollection(scope)).map((row) => row.itemID);
}

export function getNoteItemIDsByCollection(
  db: ZoteroDatabase,
  scope: CollectionScope,
): number[] {
  return db.all(noteItemIDsByCollection(scope)).map((row) => row.itemID);
}

export function getNoteItemIDsByLibrary(
  db: ZoteroDatabase,
  libraryID: number,
): number[] {
  return db.all(noteItemIDsByLibrary({ libraryID })).map((row) => row.itemID);
}
