import type { ZoteroDatabase } from "#client/database.ts";
import type { LibraryType } from "#lib/zt-library.ts";

import { libraries } from "./sql/libraries.sql";

export interface Library {
  libraryID: number;
  type: LibraryType;
  version: number;
  editable: number;
  clientVersion: number | null;
  groupID: number | null;
  name: string | null;
}

export function getLibraries(db: ZoteroDatabase): Library[] {
  return db.all(libraries());
}
