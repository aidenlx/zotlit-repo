import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import type { WebApiGroup } from "@zotlit/zotero-types/web-api";

import { USER_LIBRARY_ID } from "#lib/constants.ts";

export type ReplicaLibraryRef =
  | { readonly type: "user" }
  | { readonly type: "group"; readonly groupID: number };

export function findLibraryID(
  db: ZoteroDatabase,
  library: ReplicaLibraryRef,
): number | undefined {
  if (library.type === "user") return USER_LIBRARY_ID;
  const row = db.get<{ libraryID: number }>(
    sql`select libraryID from groups where groupID = ${library.groupID}`,
  );
  return row === undefined ? undefined : Number(row.libraryID);
}

export function upsertGroupLibrary(
  db: ZoteroDatabase,
  group: WebApiGroup,
): number {
  const known = findLibraryID(db, { type: "group", groupID: group.id });
  const libraryID =
    known ??
    Number(
      db.get<{ libraryID: number }>(
        sql`insert into libraries (type, editable, filesEditable) values ('group', 0, 0) returning libraryID`,
      )!.libraryID,
    );
  db.run(
    sql`insert into groups (groupID, libraryID, name, description, version) values (${group.id}, ${libraryID}, ${group.data.name}, ${group.data.description ?? ""}, ${group.version})
      on conflict (groupID) do update set name = excluded.name, description = excluded.description, version = excluded.version`,
  );
  return libraryID;
}

export function findItemID(
  db: ZoteroDatabase,
  libraryID: number,
  key: string,
): number | undefined {
  const row = db.get<{ itemID: number }>(
    sql`select itemID from items where libraryID = ${libraryID} and key = ${key}`,
  );
  return row === undefined ? undefined : Number(row.itemID);
}

export function findItemKey(
  db: ZoteroDatabase,
  itemID: number,
): { libraryID: number; key: string } | undefined {
  const row = db.get<{ libraryID: number; key: string }>(
    sql`select libraryID, key from items where itemID = ${itemID}`,
  );
  return row === undefined
    ? undefined
    : { libraryID: Number(row.libraryID), key: row.key };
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
