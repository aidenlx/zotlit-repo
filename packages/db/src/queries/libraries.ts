import type { ZoteroDatabase } from "#client/database.ts";
import type { LibraryType } from "#lib/zt-library.ts";

import { libraries } from "./sql/queries.gen.ts";

export interface Library {
  libraryID: number;
  type: LibraryType;
  version: number;
  clientVersion: number | null;
  groupID: number | null;
  name: string | null;
}

export function getLibraries(db: ZoteroDatabase): Library[] {
  return db.all(libraries());
}

export function getLibraryByGroupID(
  db: ZoteroDatabase,
  groupID: number,
): Library | null {
  return (
    getLibraries(db).find((library) => library.groupID === groupID) ?? null
  );
}
