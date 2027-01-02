import type { ZoteroDatabase } from "#client/database.ts";
import type { LibraryType } from "#lib/zt-library.ts";

import { libraries } from "./sql/libraries.sql";
import type { LocalReadOnlyLibrariesRow } from "./sql/localReadOnlyLibraries.sql";
import { localReadOnlyLibraries } from "./sql/localReadOnlyLibraries.sql";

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

export function getLocalReadOnlyLibraries(
  db: ZoteroDatabase,
): LocalReadOnlyLibrariesRow[] {
  return db.all(localReadOnlyLibraries());
}
