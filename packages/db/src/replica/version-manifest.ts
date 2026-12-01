import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import { localLibraryID } from "./libraries.ts";
import type { ReplicaObjectType } from "./normalize.ts";
import type { RemoteLibrary } from "./sync-store.ts";
import { json } from "./writer.ts";

const scope = (library: RemoteLibrary) =>
  sql`libraryType = ${library.type} and remoteID = ${library.id}`;

export interface ManifestPosition {
  readonly rank: number;
  readonly key: string;
  readonly version: number;
}

export function resetVersionManifest(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  { objectType, rank }: { objectType: ReplicaObjectType; rank: number },
) {
  db.run(
    "create temp table if not exists replicaVersionManifest (libraryType text, remoteID integer, objectType text, key text, version integer not null, rank integer not null, listed integer not null default 1, fetched integer, primary key(libraryType,remoteID,objectType,rank,key)) without rowid",
  );
  db.run(
    "create unique index if not exists temp.replicaVersionManifestKey on replicaVersionManifest (libraryType,remoteID,objectType,key)",
  );
  db.run(
    sql`delete from temp.replicaVersionManifest where ${scope(library)} and objectType = ${objectType} and rank >= ${rank} and fetched is null`,
  );
  db.run(
    sql`update temp.replicaVersionManifest set listed = 0 where ${scope(library)} and objectType = ${objectType} and rank >= ${rank}`,
  );
}

export function markFetched(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  {
    objectType,
    keys,
  }: { objectType: ReplicaObjectType; keys: readonly string[] },
) {
  db.run(
    sql`update temp.replicaVersionManifest set fetched = version
      where (libraryType, remoteID, objectType, key) in (
        select ${library.type}, ${library.id}, ${objectType}, value from json_each(${json(keys)}))`,
  );
}

export function appendVersionPage(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  {
    objectType,
    rank,
    page,
  }: {
    objectType: ReplicaObjectType;
    rank: number;
    page: Readonly<Record<string, number>>;
  },
) {
  db.run(sql`insert into temp.replicaVersionManifest(libraryType,remoteID,objectType,key,version,rank)
    select ${library.type}, ${library.id}, ${objectType}, key, value, ${rank} from json_each(${json(page)}) where true
    on conflict(libraryType,remoteID,objectType,key) do update set version = excluded.version, rank = min(rank, excluded.rank), listed = 1`);
}

export function versionManifest(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  {
    objectType,
    rebuild = false,
  }: { objectType: ReplicaObjectType; rebuild?: boolean },
) {
  const libraryID = localLibraryID(db, library) ?? null;
  const table = sql.identifier(objectType === "item" ? "items" : "collections");
  const entries = sql`from temp.replicaVersionManifest r
    left join ${table} l on l.libraryID=${libraryID} and l.key=r.key
    where r.libraryType=${library.type} and r.remoteID=${library.id} and r.objectType=${objectType} and r.listed = 1`;
  const held =
    objectType === "item"
      ? sql`coalesce(
          (select p.json ->> 'version' from replicaPending p where p.libraryID=${libraryID} and p.objectType='item' and p.key=r.key),
          (select s.version from replicaSkipped s where s.libraryID=${libraryID} and s.key=r.key),
          l.version)`
      : sql`l.version`;
  const fresh = sql`r.fetched is not r.version`;
  const wanted = rebuild ? fresh : sql`${fresh} and ${held} is not r.version`;
  return {
    counts() {
      const row = db.get<{ total: number; wanted: number }>(
        sql`select count(*) as total,count(*) filter(where ${wanted}) as wanted ${entries}`,
      )!;
      return { total: Number(row.total), wanted: Number(row.wanted) };
    },
    keysAfter(after: ManifestPosition | null, limit: number) {
      const rows = db
        .all<ManifestPosition>(sql`select r.rank, r.key, r.version ${entries} and ${wanted}
        ${after === null ? sql`` : sql`and (r.rank, r.key) > (${after.rank}, ${after.key})`} order by r.rank, r.key limit ${limit}`)
        .map((row) => ({
          rank: Number(row.rank),
          key: row.key,
          version: Number(row.version),
        }));
      return rows.filter((row) => row.rank === rows[0]!.rank);
    },
  };
}

export function holdsKeys(db: ZoteroDatabase, libraryID: number): boolean {
  return (
    db.get(
      sql`select 1 from items where libraryID = ${libraryID}
        union all select 1 from collections where libraryID = ${libraryID}
        union all select 1 from replicaPending where libraryID = ${libraryID}
        union all select 1 from replicaSkipped where libraryID = ${libraryID}
        limit 1`,
    ) !== undefined
  );
}

export function absentKeys(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  objectType: ReplicaObjectType,
): string[] {
  const libraryID = localLibraryID(db, library) ?? null;
  const table = sql.identifier(objectType === "item" ? "items" : "collections");
  return db
    .all<{ key: string }>(
      sql`select local.key from (
        select key from ${table} where libraryID = ${libraryID}
        union select key from replicaPending where libraryID = ${libraryID} and objectType = ${objectType}
        union select key from replicaSkipped where libraryID = ${libraryID} and ${objectType === "item" ? sql`true` : sql`false`}
      ) as local where not exists (select 1 from temp.replicaVersionManifest r where
        r.libraryType = ${library.type} and r.remoteID = ${library.id} and r.objectType = ${objectType} and r.key = local.key and r.listed = 1)
      order by local.key`,
    )
    .map((row) => row.key);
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
  const other = db.get(
    sql`select 1 from temp.replicaVersionManifest where libraryType < ${library.type}
      union all select 1 from temp.replicaVersionManifest where libraryType = ${library.type} and remoteID < ${library.id}
      union all select 1 from temp.replicaVersionManifest where libraryType = ${library.type} and remoteID > ${library.id}
      union all select 1 from temp.replicaVersionManifest where libraryType > ${library.type}
      limit 1`,
  );
  if (other === undefined) db.run("drop table temp.replicaVersionManifest");
  else
    db.run(
      sql`delete from temp.replicaVersionManifest where ${scope(library)}`,
    );
}
