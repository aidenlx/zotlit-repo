import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import type { ReplicaObjectType } from "./apply.ts";
import { findLibraryID } from "./apply.ts";
import type { RemoteLibrary } from "./sync-store.ts";

const scope = (library: RemoteLibrary) =>
  sql`libraryType = ${library.type} and remoteID = ${library.id}`;

export function resetVersionManifest(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  objectType: ReplicaObjectType,
) {
  db.run(
    "create temp table if not exists replicaVersionManifest (libraryType text, remoteID integer, objectType text, key text, version integer not null, primary key(libraryType,remoteID,objectType,key)) without rowid",
  );
  db.run(
    sql`delete from temp.replicaVersionManifest where ${scope(library)} and objectType = ${objectType}`,
  );
}

export function appendVersionPage(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  {
    objectType,
    page,
  }: { objectType: ReplicaObjectType; page: Readonly<Record<string, number>> },
) {
  db.run(sql`insert or replace into temp.replicaVersionManifest(libraryType,remoteID,objectType,key,version)
    select ${library.type}, ${library.id}, ${objectType}, key, value from json_each(${JSON.stringify(page)})`);
}

export function versionManifest(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  { objectType, rebuild }: { objectType: ReplicaObjectType; rebuild: boolean },
) {
  const libraryID =
    findLibraryID(
      db,
      library.type === "user"
        ? { type: "user" }
        : { type: "group", groupID: library.id },
    ) ?? null;
  const table = sql.identifier(objectType === "item" ? "items" : "collections");
  const entries = sql`from temp.replicaVersionManifest r
    left join replicaSyncObjects s on s.libraryType=r.libraryType and s.remoteID=r.remoteID and s.objectType=r.objectType and s.key=r.key
    left join ${table} l on l.libraryID=${rebuild ? null : libraryID} and l.key=r.key
    where r.libraryType=${library.type} and r.remoteID=${library.id} and r.objectType=${objectType}`;
  const wanted = sql`coalesce(s.version,l.version) is not r.version`;
  return {
    counts() {
      const row = db.get<{ total: number; wanted: number }>(
        sql`select count(*) as total,count(*) filter(where ${wanted}) as wanted ${entries}`,
      )!;
      return { total: Number(row.total), wanted: Number(row.wanted) };
    },
    keysAfter(after: string | null, limit: number) {
      return db
        .all<{ key: string }>(sql`select r.key ${entries} and ${wanted}
        ${after === null ? sql`` : sql`and r.key > ${after}`} order by r.key limit ${limit}`)
        .map((row) => row.key);
    },
  };
}

export function finishVersionComparison(
  db: ZoteroDatabase,
  library: RemoteLibrary,
) {
  const libraryID =
    findLibraryID(
      db,
      library.type === "user"
        ? { type: "user" }
        : { type: "group", groupID: library.id },
    ) ?? null;
  db.transaction(() => {
    db.run(sql`delete from replicaSyncDeletions where ${scope(library)}`);
    for (const objectType of ["collection", "item"] as const) {
      const table = sql.identifier(
        objectType === "item" ? "items" : "collections",
      );
      db.run(sql`insert into replicaSyncDeletions(libraryType,remoteID,objectType,key)
        select ${library.type},${library.id},${objectType},local.key from (
          select key from ${table} where libraryID=${libraryID}
          union select key from replicaSyncObjects where ${scope(library)} and objectType=${objectType}
        ) local where not exists(select 1 from temp.replicaVersionManifest r where
          r.libraryType=${library.type} and r.remoteID=${library.id} and r.objectType=${objectType} and r.key=local.key)`);
    }
    db.run(
      sql`update replicaSyncLibraries set state='complete' where ${scope(library)}`,
    );
  });
}

export function clearVersionManifest(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  { ifPresent = false }: { ifPresent?: boolean } = {},
) {
  if (
    ifPresent &&
    !db.get(
      "select 1 from sqlite_temp_master where name='replicaVersionManifest'",
    )
  )
    return;
  db.run(sql`delete from temp.replicaVersionManifest where ${scope(library)}`);
}
