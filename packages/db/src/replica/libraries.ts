import type { ZoteroDatabase } from "#client/database.ts";

import type { Group as WebApiGroup } from "@zotlit/zotero-api";

import { createGroupLibrary } from "./sql/createGroupLibrary.sql";
import { groupLibrary } from "./sql/groupLibrary.sql";
import { writeGroup } from "./sql/writeGroup.sql";

import { USER_LIBRARY_ID } from "#lib/constants.ts";

export type ReplicaLibraryRef =
  | { readonly type: "user" }
  | { readonly type: "group"; readonly groupID: number };

export function findLibraryID(
  db: ZoteroDatabase,
  library: ReplicaLibraryRef,
): number | undefined {
  if (library.type === "user") return USER_LIBRARY_ID;
  return db.get(groupLibrary({ groupID: library.groupID }))?.libraryID;
}

export function upsertGroupLibrary(
  db: ZoteroDatabase,
  group: WebApiGroup,
): number {
  const libraryID =
    findLibraryID(db, { type: "group", groupID: group.id }) ??
    db.get(createGroupLibrary())!.libraryID;
  db.run(
    writeGroup({
      groupID: group.id,
      libraryID,
      name: group.data.name,
      description: group.data.description ?? "",
      version: group.version,
    }),
  );
  return libraryID;
}

export function localLibraryID(
  db: ZoteroDatabase,
  library: { readonly type: "user" | "group"; readonly id: number },
): number | undefined {
  return findLibraryID(
    db,
    library.type === "user"
      ? { type: "user" }
      : { type: "group", groupID: library.id },
  );
}

export function libraryIDOf(
  db: ZoteroDatabase,
  library: { readonly type: "user" | "group"; readonly id: number },
  group?: WebApiGroup,
): number {
  const libraryID =
    library.type === "group" && group
      ? upsertGroupLibrary(db, group)
      : localLibraryID(db, library);
  if (libraryID === undefined)
    throw new Error(`The group ${library.id} has no group record`);
  return libraryID;
}
