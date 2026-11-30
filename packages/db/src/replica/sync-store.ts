import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";

import { workerMemoryBudgetBytes } from "@zotlit/shared/worker-memory";
import type {
  WebApiCollection,
  WebApiGroup,
  WebApiItem,
} from "@zotlit/zotero-types/web-api";

import type { ReplicaObjectType, ReplicaProblem } from "./apply.ts";
import {
  applyRecordSteps,
  findLibraryID,
  newReplicaOrphans,
  purgeOrphans,
  upsertGroupLibrary,
} from "./apply.ts";
import type { ReplicaAccount } from "./create.ts";
import { writeReplicaAccount } from "./create.ts";

import { USER_LIBRARY_ID } from "#lib/constants.ts";

export interface RemoteLibrary {
  readonly type: "user" | "group";
  readonly id: number;
}

export type SyncLibraryState = "idle" | "downloading" | "complete" | "remove";

export interface SyncLibraryStatus {
  readonly library: RemoteLibrary;
  readonly state: SyncLibraryState;
  readonly sinceVersion: number;
  readonly targetVersion: number | null;
  readonly committedVersion: number | null;
  readonly lastSync: Temporal.Instant | null;
  readonly retained: { readonly deferred: number; readonly skipped: number };
}

function where(library: RemoteLibrary) {
  return sql`libraryType = ${library.type} and remoteID = ${library.id}`;
}

export function committedVersion(
  db: ZoteroDatabase,
  library: RemoteLibrary,
): number | null {
  const libraryID = localLibraryID(db, library);
  if (libraryID === undefined) return null;
  const row = db.get<{ version: number }>(
    sql`select version from libraries where libraryID = ${libraryID}`,
  );
  return row === undefined ? null : Number(row.version);
}

function localLibraryID(
  db: ZoteroDatabase,
  library: RemoteLibrary,
): number | undefined {
  return library.type === "user"
    ? USER_LIBRARY_ID
    : findLibraryID(db, { type: "group", groupID: library.id });
}

export function storedGroupVersions(db: ZoteroDatabase): Map<number, number> {
  return new Map(
    db
      .all<{ groupID: number; version: number }>(
        sql`select groupID, version from groups`,
      )
      .map((row) => [Number(row.groupID), Number(row.version)]),
  );
}

export function storedObjectVersions(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  objectType: ReplicaObjectType,
): Map<string, number> {
  const versions = new Map<string, number>();
  const libraryID = localLibraryID(db, library);
  if (libraryID !== undefined) {
    const table = objectType === "item" ? "items" : "collections";
    for (const row of db.all<{ key: string; version: number }>(
      sql`select key, version from ${sql.identifier(table)} where libraryID = ${libraryID}`,
    )) {
      versions.set(row.key, Number(row.version));
    }
  }
  for (const [key, version] of stagedObjectVersions(db, library, objectType))
    versions.set(key, version);
  return versions;
}

export function stagedObjectVersions(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  objectType: ReplicaObjectType,
): Map<string, number> {
  return new Map(
    db
      .all<{ key: string; version: number }>(
        sql`select key, version from replicaSyncObjects where ${where(library)} and objectType = ${objectType}`,
      )
      .map((row) => [row.key, Number(row.version)]),
  );
}

export function stageAccount(
  db: ZoteroDatabase,
  { userID, username }: ReplicaAccount,
): void {
  const stored = new Map(
    db
      .all<{ key: string; value: unknown }>(
        sql`select key, value from settings where setting = 'account' and key in ('userID', 'username')`,
      )
      .map((row) => [row.key, String(row.value)]),
  );
  if (
    stored.get("userID") === String(userID) &&
    stored.get("username") === username
  ) {
    db.run(sql`delete from replicaSyncAccount`);
    return;
  }
  db.run(
    sql`insert into replicaSyncAccount (account, userID, username) values (1, ${userID}, ${username})
      on conflict (account) do update set userID = excluded.userID, username = excluded.username`,
  );
}

export interface LibraryPass {
  readonly library: RemoteLibrary;
  readonly sinceVersion: number;
  readonly targetVersion: number;
  readonly group?: WebApiGroup;
  readonly notesAccess?: boolean;
  readonly rebuild?: boolean;
}

export function committedNotesAccess(
  db: ZoteroDatabase,
  library: RemoteLibrary,
): boolean | null {
  const row = db.get<{ notesAccess: number | null }>(
    sql`select notesAccess from replicaSyncLibraries where ${where(library)}`,
  );
  return row?.notesAccess == null ? null : Number(row.notesAccess) === 1;
}

export function beginLibraryPass(
  db: ZoteroDatabase,
  {
    library,
    sinceVersion,
    targetVersion,
    group,
    notesAccess = true,
    rebuild = false,
  }: LibraryPass,
): void {
  db.transaction(() => {
    db.run(
      sql`insert into replicaSyncLibraries (libraryType, remoteID, state, sinceVersion, targetVersion, targetNotesAccess, targetRebuild, groupJSON)
        values (${library.type}, ${library.id}, 'downloading', ${sinceVersion}, ${targetVersion}, ${notesAccess ? 1 : 0}, ${rebuild ? 1 : 0},
          ${group ? JSON.stringify(group) : null})
        on conflict (libraryType, remoteID) do update set state = 'downloading', sinceVersion = excluded.sinceVersion,
          targetVersion = excluded.targetVersion, targetNotesAccess = excluded.targetNotesAccess,
          targetRebuild = excluded.targetRebuild, groupJSON = coalesce(excluded.groupJSON, groupJSON)`,
    );
    db.run(sql`delete from replicaSyncDeletions where ${where(library)}`);
  });
}

const SQLITE_VARIABLE_LIMIT = 999;
const STAGE_LIBRARY_VARIABLES = 3;
const STAGED_ROW_VARIABLES = 4;
const STAGE_PAGE_ROWS = Math.floor(
  (SQLITE_VARIABLE_LIMIT - STAGE_LIBRARY_VARIABLES) / STAGED_ROW_VARIABLES,
);

export function stageObjects(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  objects: {
    readonly collections?: readonly WebApiCollection[];
    readonly items?: readonly WebApiItem[];
  },
): void {
  db.transaction(() => {
    for (const [objectType, list] of [
      ["collection", objects.collections ?? []],
      ["item", objects.items ?? []],
    ] as const) {
      for (let start = 0; start < list.length; start += STAGE_PAGE_ROWS) {
        const rows = list
          .slice(start, start + STAGE_PAGE_ROWS)
          .map(
            (object) =>
              sql`(${object.key}, ${object.version}, ${parentKeyOf(object)}, ${JSON.stringify(object)})`,
          );
        db.run(
          sql`with downloaded(key, version, parentKey, json) as (values ${sql.join(rows, sql`, `)})
            insert into replicaSyncObjects (libraryType, remoteID, objectType, key, version, state, parentKey, json)
            select ${library.type}, ${library.id}, ${objectType}, key, version, 'pending', parentKey, json
              from downloaded where true
            on conflict (libraryType, remoteID, objectType, key) do update set version = excluded.version,
              state = 'pending', vocabularyVersion = null, parentKey = excluded.parentKey, json = excluded.json`,
        );
      }
    }
  });
}

const GROUP_LAST_READ_RE = /^lastRead_g[0-9]+_[A-Z0-9]{8}$/;

export function isGroupLastReadSetting(key: string): boolean {
  return GROUP_LAST_READ_RE.test(key);
}

export function stageSettings(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  settings: Readonly<Record<string, number | null>>,
): void {
  db.transaction(() => insertSettings(db, library, settings));
}

const STAGED_SETTING_VARIABLES = 2;
const SETTING_PAGE_ROWS = Math.floor(
  (SQLITE_VARIABLE_LIMIT - STAGE_LIBRARY_VARIABLES) / STAGED_SETTING_VARIABLES,
);

function insertSettings(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  settings: Readonly<Record<string, number | null>>,
): void {
  const entries = Object.entries(settings);
  for (let start = 0; start < entries.length; start += SETTING_PAGE_ROWS) {
    const rows = entries
      .slice(start, start + SETTING_PAGE_ROWS)
      .map(([key, value]) => sql`(${key}, ${value})`);
    db.run(
      sql`with downloaded(key, value) as (values ${sql.join(rows, sql`, `)})
        insert into replicaSyncSettings (libraryType, remoteID, key, value)
        select ${library.type}, ${library.id}, key, value from downloaded where true
        on conflict (libraryType, remoteID, key) do update set value = excluded.value`,
    );
  }
}

export function replaceStagedSettings(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  settings: Readonly<Record<string, number | null>>,
): void {
  db.transaction(() => {
    db.run(sql`delete from replicaSyncSettings where ${where(library)}`);
    insertSettings(db, library, settings);
  });
}

export function storedGroupLastReadSettings(db: ZoteroDatabase): string[] {
  return db
    .all<{ key: string }>(
      sql`select key from replicaSyncReadTimes order by key`,
    )
    .map((row) => row.key);
}

function commitReadTimes(db: ZoteroDatabase, library: RemoteLibrary): void {
  db.run(
    sql`delete from replicaSyncReadTimes where key in (
      select key from replicaSyncSettings where ${where(library)} and (value is null or value = 0))`,
  );
  db.run(
    sql`insert into replicaSyncReadTimes (key, lastRead)
      select key, value from replicaSyncSettings where ${where(library)} and value is not null and value != 0
      on conflict (key) do update set lastRead = excluded.lastRead`,
  );
  db.run(sql`delete from replicaSyncSettings where ${where(library)}`);
}

function writeGroupReadTimes(db: ZoteroDatabase): number {
  const result = db.run(
    sql`update itemAttachments set lastRead = setting.lastRead
      from (
        select a.itemID, r.lastRead
        from itemAttachments a join items i using (itemID) join groups g using (libraryID)
        left join replicaSyncReadTimes r on r.key = 'lastRead_g' || g.groupID || '_' || i.key
      ) as setting
      where itemAttachments.itemID = setting.itemID
        and itemAttachments.lastRead is not setting.lastRead`,
  ) as { changes?: number } | undefined;
  return Number(result?.changes ?? 0);
}

function parentKeyOf(object: WebApiCollection | WebApiItem): string | null {
  const data = object.data as {
    readonly parentCollection?: string | false;
    readonly parentItem?: string | false;
  };
  return data.parentCollection || data.parentItem || null;
}

export const DEFAULT_REPLICA_LOCALE = "en-US";

export class ReplicaLanguageMismatch extends Error {
  override readonly name = "ReplicaLanguageMismatch";
  readonly recorded: string;
  readonly asked: string;
  constructor(recorded: string, asked: string) {
    super(
      `The replica holds dates read in ${recorded}, and the apply asks for ${asked}`,
    );
    this.recorded = recorded;
    this.asked = asked;
  }
}

export function replicaLocale(db: ZoteroDatabase): string | null {
  const row = db.get<{ value: string }>(
    sql`select value from replicaSyncMeta where key = 'zoteroLocale'`,
  );
  return row === undefined ? null : row.value;
}

export function storedAccountUserID(db: ZoteroDatabase): number | undefined {
  const row = db.get<{ userID: unknown }>(
    sql`select userID from replicaSyncAccount where account = 1
      union all select value from settings where setting = 'account' and key = 'userID' limit 1`,
  );
  return row === undefined ? undefined : Number(row.userID);
}

export function completeLibraryPass(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  deleted: {
    readonly collections: readonly string[];
    readonly items: readonly string[];
  },
): void {
  db.transaction(() => {
    db.run(sql`delete from replicaSyncDeletions where ${where(library)}`);
    for (const [objectType, keys] of [
      ["collection", deleted.collections],
      ["item", deleted.items],
    ] as const) {
      for (const key of keys) {
        db.run(
          sql`insert into replicaSyncDeletions (libraryType, remoteID, objectType, key)
            values (${library.type}, ${library.id}, ${objectType}, ${key}) on conflict do nothing`,
        );
      }
    }
    db.run(
      sql`update replicaSyncLibraries set state = 'complete' where ${where(library)}`,
    );
  });
}

export function committedLibraries(
  db: ZoteroDatabase,
  userID: number,
): RemoteLibrary[] {
  const user: RemoteLibrary = { type: "user", id: userID };
  return [
    ...((committedVersion(db, user) ?? 0) > 0 ? [user] : []),
    ...[...storedGroupVersions(db).keys()].map((id): RemoteLibrary => ({
      type: "group",
      id,
    })),
  ];
}

export function stageLibraryRemoval(
  db: ZoteroDatabase,
  library: RemoteLibrary,
): void {
  db.run(
    sql`insert into replicaSyncLibraries (libraryType, remoteID, state) values (${library.type}, ${library.id}, 'remove')
      on conflict (libraryType, remoteID) do update set state = 'remove'`,
  );
}

export interface ListedLibrary extends RemoteLibrary {
  readonly notesAccess: boolean;
}

export interface StagedSync {
  readonly listed: readonly ListedLibrary[];
  readonly rebuild: boolean;
}

export function reconcileStagedLibraries(
  db: ZoteroDatabase,
  { listed, rebuild }: StagedSync,
): void {
  const libraries = JSON.stringify(
    listed.map((library) => [
      library.type,
      library.id,
      library.notesAccess ? 1 : 0,
    ]),
  );
  const isListed = sql`exists (select 1 from json_each(${libraries}) j
    where j.value ->> 0 = l.libraryType and j.value ->> 1 = l.remoteID)`;
  const isCurrent = sql`exists (select 1 from json_each(${libraries}) j
    where j.value ->> 0 = l.libraryType and j.value ->> 1 = l.remoteID
      and j.value ->> 2 is l.targetNotesAccess and l.targetRebuild is ${rebuild ? 1 : 0})`;
  const stale = sql`select libraryType, remoteID from replicaSyncLibraries l
    where (state in ('downloading', 'complete') and not ${isCurrent}) or (state = 'remove' and ${isListed})`;
  const unread = sql`select libraryType, remoteID from replicaSyncLibraries l
    where libraryType = 'group' and not ${isListed} and not exists (select 1 from groups g where g.groupID = l.remoteID)`;
  db.transaction(() => {
    db.run(
      sql`delete from replicaSyncObjects where state = 'pending' and (libraryType, remoteID) in (${stale})`,
    );
    for (const table of ["replicaSyncDeletions", "replicaSyncSettings"]) {
      db.run(
        sql`delete from ${sql.identifier(table)} where (libraryType, remoteID) in (${stale})`,
      );
    }
    db.run(
      sql`update replicaSyncLibraries set state = 'idle', targetVersion = null, targetNotesAccess = null, targetRebuild = null,
          groupJSON = null where (libraryType, remoteID) in (${stale})`,
    );
    for (const table of ["replicaSyncObjects", "replicaSyncLibraries"]) {
      db.run(
        sql`delete from ${sql.identifier(table)} where (libraryType, remoteID) in (${unread})`,
      );
    }
    db.run(
      sql`delete from replicaSyncDeletions where (libraryType, remoteID) in (
        select libraryType, remoteID from replicaSyncLibraries where state = 'complete')`,
    );
    db.run(
      sql`update replicaSyncLibraries set state = 'downloading' where state = 'complete'`,
    );
  });
}

export function recordUnchanged(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  now: Temporal.Instant,
): void {
  db.run(
    sql`insert into replicaSyncLibraries (libraryType, remoteID, state, sinceVersion, lastSync)
      values (${library.type}, ${library.id}, 'idle', 0, ${now.epochMilliseconds})
      on conflict (libraryType, remoteID) do update set lastSync = excluded.lastSync`,
  );
}

export function readSyncStatus(db: ZoteroDatabase): SyncLibraryStatus[] {
  return db
    .all<{
      libraryType: "user" | "group";
      remoteID: number;
      state: SyncLibraryState;
      sinceVersion: number;
      targetVersion: number | null;
      lastSync: number | null;
    }>(
      sql`select libraryType, remoteID, state, sinceVersion, targetVersion, lastSync from replicaSyncLibraries order by libraryType desc, remoteID`,
    )
    .map((row) => {
      const library: RemoteLibrary = {
        type: row.libraryType,
        id: Number(row.remoteID),
      };
      const retained = (state: string) =>
        Number(
          db.get<{ n: number }>(
            sql`select count(*) as n from replicaSyncObjects where ${where(library)} and state = ${state}`,
          )!.n,
        );
      return {
        library,
        state: row.state,
        sinceVersion: Number(row.sinceVersion),
        targetVersion:
          row.targetVersion === null ? null : Number(row.targetVersion),
        committedVersion: committedVersion(db, library),
        lastSync:
          row.lastSync === null
            ? null
            : Temporal.Instant.fromEpochMilliseconds(Number(row.lastSync)),
        retained: {
          deferred: retained("deferred"),
          skipped: retained("skipped"),
        },
      };
    });
}

export function hasStagedPasses(db: ZoteroDatabase): boolean {
  return (
    db.get(
      sql`select 1 from replicaSyncLibraries where state in ('complete', 'remove')
        union all select 1 from replicaSyncAccount limit 1`,
    ) !== undefined
  );
}

export interface AppliedLibrary {
  readonly library: RemoteLibrary;
  readonly outcome: "applied" | "removed";
  readonly version: number | null;
  readonly applied: number;
  readonly removed: number;
  readonly changed: boolean;
  readonly deferred: readonly ReplicaProblem[];
  readonly skipped: readonly ReplicaProblem[];
}

export const APPLY_PAGE_SIZE = 500;

export interface ApplyStagedOptions {
  readonly now: Temporal.Instant;
  readonly currentYear?: number;
  readonly locale?: string;
  readonly replacesLocale?: boolean;
  readonly pageSize?: number;
  readonly budgetBytes?: number;
}

export interface ApplyStep {
  readonly applied: number;
  readonly total: number;
}

function drain<R>(steps: Generator<ApplyStep, R>): R {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

export function applyStagedPasses(
  db: ZoteroDatabase,
  options: ApplyStagedOptions,
): AppliedLibrary[] {
  return db.transaction(() => drain(applyStagedSteps(db, options)));
}

export function* applyStagedSteps(
  db: ZoteroDatabase,
  {
    now,
    currentYear,
    locale: asked,
    replacesLocale = false,
    budgetBytes = workerMemoryBudgetBytes(),
    pageSize = Math.floor((budgetBytes / (32 * 1024 ** 2)) * APPLY_PAGE_SIZE),
  }: ApplyStagedOptions,
): Generator<ApplyStep, AppliedLibrary[]> {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new RangeError(
      `The apply page size must be a positive integer, not ${pageSize}`,
    );
  }
  const recorded = replacesLocale ? null : replicaLocale(db);
  if (recorded !== null && asked !== undefined && asked !== recorded)
    throw new ReplicaLanguageMismatch(recorded, asked);
  const locale = recorded ?? asked ?? DEFAULT_REPLICA_LOCALE;
  if (recorded === null)
    db.run(
      sql`insert into replicaSyncMeta (key, value) values ('zoteroLocale', ${locale})
        on conflict (key) do update set value = excluded.value`,
    );
  const account = db.get<{ userID: number; username: string }>(
    sql`select userID, username from replicaSyncAccount where account = 1`,
  );
  if (account) {
    writeReplicaAccount(db, {
      userID: Number(account.userID),
      username: account.username,
    });
    db.run(sql`delete from replicaSyncAccount`);
  }
  const vocabularyVersion = Number(
    db.get<{ version: number }>(
      sql`select version from version where schema = 'globalSchema'`,
    )?.version ?? 0,
  );
  const rows = db.all<{
    libraryType: "user" | "group";
    remoteID: number;
    state: SyncLibraryState;
    targetVersion: number | null;
    targetRebuild: number | null;
    groupJSON: string | null;
  }>(
    sql`select libraryType, remoteID, state, targetVersion, targetRebuild, groupJSON from replicaSyncLibraries
      where state in ('complete', 'remove') order by libraryType desc, remoteID`,
  );
  const progress = {
    applied: 0,
    total: rows.reduce(
      (total, row) =>
        row.state === "complete"
          ? total +
            stagedWork(
              db,
              { type: row.libraryType, id: Number(row.remoteID) },
              vocabularyVersion,
            )
          : total,
      0,
    ),
  };
  for (const row of rows) {
    if (row.state !== "complete" || Number(row.targetRebuild) !== 1) continue;
    const libraryID = localLibraryID(db, {
      type: row.libraryType,
      id: Number(row.remoteID),
    });
    if (libraryID !== undefined)
      yield* clearLibrarySteps(db, libraryID, {
        pageSize,
        progress,
        budgetBytes,
      });
  }
  const results: AppliedLibrary[] = [];
  for (const row of rows) {
    const library: RemoteLibrary = {
      type: row.libraryType,
      id: Number(row.remoteID),
    };
    if (row.state === "remove") {
      results.push(
        yield* removeLibrary(db, { library, pageSize, progress, budgetBytes }),
      );
      continue;
    }
    results.push(
      yield* applyLibrary(db, {
        library,
        targetVersion: Number(row.targetVersion),
        group:
          row.groupJSON === null
            ? undefined
            : (JSON.parse(row.groupJSON) as WebApiGroup),
        vocabularyVersion,
        now,
        currentYear,
        locale,
        pageSize,
        budgetBytes,
        progress,
      }),
    );
  }
  if (results.some((result) => result.outcome === "applied")) {
    const changed = writeGroupReadTimes(db);
    const owner = Math.max(
      results.findIndex((result) => result.library.type === "user"),
      0,
    );
    const counted = results[owner];
    if (changed > 0 && counted)
      results[owner] = {
        ...counted,
        applied: counted.applied + changed,
        changed: true,
      };
  }
  return results;
}

function stagedWork(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  vocabularyVersion: number,
): number {
  const row = db.get<{ n: number }>(
    sql`select (select count(*) from replicaSyncObjects where ${where(library)}
        and (state != 'skipped' or vocabularyVersion < ${vocabularyVersion}))
      + (select count(*) from replicaSyncDeletions where ${where(library)}) as n`,
  );
  return Number(row?.n ?? 0);
}

function* withProgress<R>(steps: Generator<void, R>, progress: ApplyStep) {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    yield progress;
  }
}

function* applyLibrary(
  db: ZoteroDatabase,
  {
    library,
    targetVersion,
    group,
    vocabularyVersion,
    now,
    currentYear,
    locale,
    budgetBytes,
    pageSize,
    progress,
  }: {
    library: RemoteLibrary;
    targetVersion: number;
    group: WebApiGroup | undefined;
    vocabularyVersion: number;
    now: Temporal.Instant;
    currentYear: number | undefined;
    locale: string | undefined;
    budgetBytes: number;
    pageSize: number;
    progress: { applied: number } & ApplyStep;
  },
): Generator<ApplyStep, AppliedLibrary> {
  const renamed = group !== undefined && groupRecordDiffers(db, group);
  const libraryID =
    library.type === "user"
      ? USER_LIBRARY_ID
      : group
        ? upsertGroupLibrary(db, group)
        : findLibraryID(db, { type: "group", groupID: library.id });
  if (libraryID === undefined) {
    throw new Error(
      `The staged pass of group ${library.id} has no group record`,
    );
  }
  const related =
    db.get(sql`select 1 from replicaSyncObjects s where s.libraryType = ${library.type}
    and s.remoteID = ${library.id} and s.parentKey is not null and exists (
      select 1 from replicaSyncObjects p where p.libraryType=s.libraryType and p.remoteID=s.remoteID
      and p.objectType=s.objectType and p.key=s.parentKey) limit 1`) !==
    undefined;
  if (related)
    yield* prepareApplyOrder(db, {
      library,
      vocabularyVersion,
      progress,
      budgetBytes,
    });
  for (const page of deletionPages(db, library, pageSize)) {
    for (const objectType of ["collection", "item"] as const) {
      const keys = page
        .filter((row) => row.objectType === objectType)
        .map((row) => row.key);
      if (!keys.length) continue;
      const deletedKeys = sql`select value from json_each(${JSON.stringify(keys)})`;
      if (related) {
        db.run(
          sql`delete from temp.replicaApplyOrder where objectType = ${objectType} and key in (${deletedKeys})`,
        );
        progress.applied += Number(
          db.get<{ n: number }>("select changes() as n")!.n,
        );
      } else {
        progress.applied += Number(
          db.get<{
            n: number;
          }>(sql`select count(*) as n from replicaSyncObjects where ${where(library)}
          and objectType = ${objectType} and key in (${deletedKeys}) and (state <> 'skipped' or coalesce(vocabularyVersion,0) < ${vocabularyVersion})`)!
            .n,
        );
      }
      db.run(
        sql`delete from replicaSyncObjects where ${where(library)} and objectType = ${objectType} and key in (${deletedKeys})`,
      );
    }
    yield { ...progress };
  }
  const candidates = collectOrphans(db, pageSize, budgetBytes);
  const options = {
    orphans: candidates.pending,
    now,
    ...(currentYear === undefined ? {} : { currentYear }),
    ...(locale === undefined ? {} : { locale }),
  };
  const totals = { applied: 0, removed: 0 };
  const deferred: ReplicaProblem[] = [];
  const skipped: ReplicaProblem[] = [];
  for (const objectType of ["collection", "item"] as const) {
    let after = { depth: -1, key: "" };
    for (;;) {
      const rows = db.all<{ depth: number; key: string; json: string }>(
        related
          ? sql`
        select planned.depth, planned.key, staged.json
        from temp.replicaApplyOrder planned
        join replicaSyncObjects staged on staged.libraryType = ${library.type}
          and staged.remoteID = ${library.id} and staged.objectType = planned.objectType and staged.key = planned.key
        where planned.objectType = ${objectType} and (planned.depth, planned.key) > (${after.depth}, ${after.key})
        order by planned.depth, planned.key limit ${pageSize}`
          : sql`select 0 as depth,key,json from replicaSyncObjects where ${where(library)} and objectType=${objectType} and key > ${after.key} and (state <> 'skipped' or coalesce(vocabularyVersion,0) < ${vocabularyVersion}) order by key limit ${pageSize}`,
      );
      if (!rows.length) break;
      const last = rows.at(-1)!;
      after = { depth: Number(last.depth), key: last.key };
      const objects = rows.map(
        (row) => JSON.parse(row.json) as WebApiCollection & WebApiItem,
      );
      const result = yield* withProgress(
        applyRecordSteps(
          db,
          objectType === "collection"
            ? { libraryID, collections: objects }
            : { libraryID, items: objects },
          options,
        ),
        { ...progress },
      );
      candidates.spillPage();
      totals.applied +=
        result.applied.collections.length + result.applied.items.length;
      deferred.push(...result.deferred);
      skipped.push(...result.skipped);
      const keysIn = (keys: readonly string[]) =>
        sql`${where(library)} and objectType = ${objectType}
          and key in (select value from json_each(${JSON.stringify(keys)}))`;
      const applied =
        result.applied[objectType === "item" ? "items" : "collections"];
      if (applied.length)
        db.run(sql`delete from replicaSyncObjects where ${keysIn(applied)}`);
      for (const state of ["deferred", "skipped"] as const) {
        const problems = result[state];
        if (problems.length)
          db.run(sql`update replicaSyncObjects set state = ${state},
            vocabularyVersion = ${state === "skipped" ? vocabularyVersion : null}
            where ${keysIn(problems.map((problem) => problem.key))}`);
      }
      progress.applied += objects.length;
      yield { ...progress };
    }
  }
  if (related) db.run("drop table temp.replicaApplyOrder");
  for (const page of deletionPages(db, library, pageSize)) {
    const keysOf = (objectType: ReplicaObjectType) =>
      page.filter((row) => row.objectType === objectType).map((row) => row.key);
    const result = yield* withProgress(
      applyRecordSteps(
        db,
        {
          libraryID,
          deleted: { collections: keysOf("collection"), items: keysOf("item") },
        },
        options,
      ),
      { ...progress },
    );
    candidates.spillPage();
    totals.removed +=
      result.removed.collections.length + result.removed.items.length;
    progress.applied += page.length;
    yield { ...progress };
  }
  yield* candidates.purge(progress);
  db.run(sql`delete from replicaSyncDeletions where ${where(library)}`);
  if (library.type === "user") commitReadTimes(db, library);
  db.run(
    sql`update libraries set version = ${targetVersion}, lastSync = ${Math.floor(now.epochMilliseconds / 1000)} where libraryID = ${libraryID}`,
  );
  db.run(
    sql`update replicaSyncLibraries set state = 'idle', sinceVersion = ${targetVersion}, targetVersion = null,
      notesAccess = targetNotesAccess, targetNotesAccess = null, targetRebuild = null, groupJSON = null,
      lastSync = ${now.epochMilliseconds}
      where ${where(library)}`,
  );
  return {
    library,
    outcome: "applied",
    version: targetVersion,
    applied: totals.applied,
    removed: totals.removed,
    changed: renamed || totals.applied > 0 || totals.removed > 0,
    deferred,
    skipped,
  };
}

function groupRecordDiffers(db: ZoteroDatabase, group: WebApiGroup): boolean {
  const stored = db.get<{ name: string; description: string }>(
    sql`select name, description from groups where groupID = ${group.id}`,
  );
  return (
    stored?.name !== group.data.name ||
    stored.description !== (group.data.description ?? "")
  );
}

const PURGE_CHUNK = 5000;
const STAGING_CHUNK = 1000;

function collectOrphans(
  db: ZoteroDatabase,
  pageSize: number,
  budgetBytes: number,
) {
  const pending = newReplicaOrphans();
  const kinds = ["valueIDs", "creatorIDs", "tagIDs"] as const;
  const limit = Math.min(PURGE_CHUNK, pageSize * 4);
  const residentLimit = Math.max(1, Math.floor(budgetBytes / 512));
  let spilled = false;
  function flush() {
    for (const kind of kinds) {
      const ids = pending[kind];
      if (!ids.size) continue;
      db.run(sql`insert or ignore into temp.replicaOrphans(kind,id)
        select ${kind}, value from json_each(${JSON.stringify([...ids])})`);
      ids.clear();
    }
  }
  return {
    pending,
    spillPage() {
      if (
        kinds.reduce((count, kind) => count + pending[kind].size, 0) <=
        residentLimit
      )
        return;
      if (!spilled) {
        db.run(
          "create temp table replicaOrphans (kind text not null, id integer not null, primary key(kind,id)) without rowid",
        );
        spilled = true;
      }
      flush();
    },
    *purge(progress: ApplyStep): Generator<ApplyStep> {
      if (!spilled) {
        for (const kind of kinds) {
          if (!pending[kind].size) continue;
          purgeOrphans(db, { ...newReplicaOrphans(), [kind]: pending[kind] });
          yield { ...progress };
        }
        return;
      }
      flush();
      for (const kind of kinds) {
        let after = -1;
        for (;;) {
          const rows = db.all<{ id: number }>(
            sql`select id from temp.replicaOrphans where kind = ${kind} and id > ${after} order by id limit ${limit}`,
          );
          if (!rows.length) break;
          after = rows.at(-1)!.id;
          purgeOrphans(db, {
            ...newReplicaOrphans(),
            [kind]: new Set(rows.map((row) => row.id)),
          });
          yield { ...progress };
        }
      }
      db.run("drop table temp.replicaOrphans");
    },
  };
}

function* deletionPages(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  pageSize: number,
) {
  let after = { objectType: "", key: "" };
  for (;;) {
    const rows = db.all<{ objectType: ReplicaObjectType; key: string }>(sql`
      select objectType, key from replicaSyncDeletions where ${where(library)}
      and (objectType, key) > (${after.objectType}, ${after.key})
      order by objectType, key limit ${pageSize}`);
    if (!rows.length) return;
    after = rows.at(-1)!;
    yield rows;
  }
}

function* prepareApplyOrder(
  db: ZoteroDatabase,
  {
    library,
    vocabularyVersion,
    progress,
    budgetBytes,
  }: {
    library: RemoteLibrary;
    vocabularyVersion: number;
    progress: ApplyStep;
    budgetBytes: number;
  },
): Generator<ApplyStep> {
  const chunkSize = Math.min(5000, Math.max(1, Math.floor(budgetBytes / 8192)));
  db.run(
    "create temp table replicaApplyOrder (objectType text not null, key text not null, parentKey text, depth integer not null, primary key(objectType,key)) without rowid",
  );
  db.run(
    "create index temp.replicaApplyDepth on replicaApplyOrder(objectType,depth,key)",
  );
  db.run(
    "create index temp.replicaApplyParent on replicaApplyOrder(objectType,parentKey,depth,key)",
  );
  for (const objectType of ["collection", "item"] as const) {
    let after = "";
    for (;;) {
      const { last } = db.get<{ last: string | null }>(sql`
        select max(key) as last from (select key from replicaSyncObjects
        where ${where(library)} and objectType = ${objectType} and key > ${after}
        order by key limit ${chunkSize})`)!;
      if (last === null) break;
      db.run(sql`insert into temp.replicaApplyOrder(objectType,key,parentKey,depth)
        select s.objectType,s.key,s.parentKey, case when s.parentKey is null or not exists (
          select 1 from replicaSyncObjects p where p.libraryType = s.libraryType and p.remoteID = s.remoteID
          and p.objectType = s.objectType and p.key = s.parentKey and
          (p.state <> 'skipped' or coalesce(p.vocabularyVersion,0) < ${vocabularyVersion})
        ) then 0 else -1 end from replicaSyncObjects s
        where s.libraryType = ${library.type} and s.remoteID = ${library.id} and s.objectType = ${objectType}
        and s.key > ${after} and s.key <= ${last}
        and (s.state <> 'skipped' or coalesce(s.vocabularyVersion,0) < ${vocabularyVersion})`);
      after = last;
      yield { ...progress };
    }
    let depth = 0;
    for (;;) {
      let parent = "";
      let advanced = false;
      for (;;) {
        const roots = db.all<{
          key: string;
        }>(sql`select key from temp.replicaApplyOrder
          where objectType = ${objectType} and depth = ${depth} and key > ${parent} order by key limit ${chunkSize}`);
        if (!roots.length) break;
        const keys = JSON.stringify(roots.map((row) => row.key));
        parent = roots.at(-1)!.key;
        let changed: number;
        do {
          db.run(sql`update temp.replicaApplyOrder set depth = ${depth + 1}
            where objectType = ${objectType} and key in (
              select key from temp.replicaApplyOrder indexed by replicaApplyParent
              where objectType = ${objectType} and depth = -1 and parentKey in (select value from json_each(${keys}))
              limit ${chunkSize})`);
          changed = Number(db.get<{ n: number }>("select changes() as n")!.n);
          if (changed) advanced = true;
          yield { ...progress };
        } while (changed === chunkSize);
      }
      depth++;
      if (!advanced) break;
    }
    for (;;) {
      db.run(sql`update temp.replicaApplyOrder set depth = ${depth} where objectType = ${objectType} and key in (
        select key from temp.replicaApplyOrder where objectType = ${objectType} and depth = -1 limit ${chunkSize})`);
      const changed = Number(db.get<{ n: number }>("select changes() as n")!.n);
      if (changed < chunkSize) break;
      yield { ...progress };
    }
  }
}

interface GroupRemoval {
  readonly budgetBytes: number;
  readonly pageSize: number;
  readonly progress: ApplyStep;
}

function* removeLibrary(
  db: ZoteroDatabase,
  {
    library,
    pageSize,
    progress,
    budgetBytes,
  }: GroupRemoval & { readonly library: RemoteLibrary },
): Generator<ApplyStep, AppliedLibrary> {
  const removed =
    library.type === "group"
      ? yield* removeGroupSteps(db, library.id, {
          pageSize,
          progress,
          budgetBytes,
        })
      : yield* clearPersonalLibrarySteps(db, {
          pageSize,
          progress,
          budgetBytes,
        });
  db.run(sql`delete from replicaSyncSettings where ${where(library)}`);
  for (const table of ["replicaSyncObjects", "replicaSyncDeletions"] as const) {
    for (;;) {
      const batch = db.all<{ objectType: string; key: string }>(
        sql`select objectType, key from ${sql.identifier(table)} where ${where(library)} limit ${STAGING_CHUNK}`,
      );
      if (batch.length === 0) break;
      db.run(
        sql`delete from ${sql.identifier(table)} where ${where(library)} and (objectType, key) in (
          select value ->> 0, value ->> 1 from json_each(${JSON.stringify(batch.map((row) => [row.objectType, row.key]))}))`,
      );
      yield { ...progress };
    }
  }
  db.run(sql`delete from replicaSyncLibraries where ${where(library)}`);
  return {
    library,
    outcome: "removed",
    version: null,
    applied: 0,
    removed,
    changed: true,
    deferred: [],
    skipped: [],
  };
}

export function removeGroupLibrary(
  db: ZoteroDatabase,
  groupID: number,
): number {
  return drain(
    removeGroupSteps(db, groupID, {
      pageSize: APPLY_PAGE_SIZE,
      budgetBytes: workerMemoryBudgetBytes(),
      progress: { applied: 0, total: 0 },
    }),
  );
}

function* removeGroupSteps(
  db: ZoteroDatabase,
  groupID: number,
  removal: GroupRemoval,
): Generator<ApplyStep, number> {
  const libraryID = findLibraryID(db, { type: "group", groupID });
  if (libraryID === undefined) return 0;
  const removed = yield* clearLibrarySteps(db, libraryID, removal);
  db.run(sql`delete from groups where groupID = ${groupID}`);
  db.run(sql`delete from libraries where libraryID = ${libraryID}`);
  return removed;
}

function* clearPersonalLibrarySteps(
  db: ZoteroDatabase,
  removal: GroupRemoval,
): Generator<ApplyStep, number> {
  const removed = yield* clearLibrarySteps(db, USER_LIBRARY_ID, removal);
  db.run(
    sql`update itemAttachments set lastRead = null where lastRead is not null`,
  );
  db.run(sql`delete from replicaSyncReadTimes`);
  db.run(
    sql`update libraries set version = 0, lastSync = 0 where libraryID = ${USER_LIBRARY_ID}`,
  );
  return removed;
}

function* clearLibrarySteps(
  db: ZoteroDatabase,
  libraryID: number,
  { pageSize, progress, budgetBytes }: GroupRemoval,
): Generator<ApplyStep, number> {
  const candidates = collectOrphans(db, pageSize, budgetBytes);
  let removed = 0;
  for (const table of ["items", "collections"] as const) {
    let after: string | null = null;
    for (;;) {
      const keys: string[] = db
        .all<{ key: string }>(
          sql`select key from ${sql.identifier(table)} where libraryID = ${libraryID}
            ${after === null ? sql`` : sql`and key > ${after}`} order by key limit ${pageSize}`,
        )
        .map((row) => row.key);
      if (keys.length === 0) break;
      after = keys.at(-1)!;
      const result = yield* withProgress(
        applyRecordSteps(
          db,
          {
            libraryID,
            deleted:
              table === "items" ? { items: keys } : { collections: keys },
          },
          { orphans: candidates.pending },
        ),
        { ...progress },
      );
      candidates.spillPage();
      removed +=
        result.removed.items.length + result.removed.collections.length;
      yield { ...progress };
    }
  }
  yield* candidates.purge(progress);
  return removed;
}
