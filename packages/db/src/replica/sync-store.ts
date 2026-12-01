import type { ZoteroDatabase } from "#client/database.ts";
import type { ZoteroUserIdentity } from "#queries/account.ts";
import { regex } from "arkregex";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import type {
  WebApiCollection,
  WebApiGroup,
  WebApiItem,
} from "@zotlit/zotero-types/web-api";

import {
  ACTIVITY_COMMITS,
  CLOSED_KEY,
  closeBuild,
  SEARCH_RANGE,
} from "./close.ts";
import type { ReplicaAccount } from "./create.ts";
import { writeReplicaAccount } from "./create.ts";
import { libraryIDOf, localLibraryID } from "./libraries.ts";
import type { ReplicaProblem } from "./normalize.ts";
import { WAVE_SIZE, waves } from "./wave.ts";
import type { LibraryKeys, WaveReport, WriterOptions } from "./writer.ts";
import {
  compareKey,
  drain,
  emptyReport,
  hasTable,
  json,
  refreshActivity,
  ReplicaWriter,
  sliced,
} from "./writer.ts";

import { USER_LIBRARY_ID } from "#lib/constants.ts";
import { zoteroIdentityOf } from "#queries/account.ts";

export interface RemoteLibrary {
  readonly type: "user" | "group";
  readonly id: number;
}

export const sameLibrary = (a: RemoteLibrary, b: RemoteLibrary) =>
  a.type === b.type && a.id === b.id;

export function unlisted(
  listed: readonly RemoteLibrary[],
  type: SQL,
  id: SQL,
): SQL {
  return sql`not exists (select 1 from json_each(${json(listed.map((library) => [library.type, library.id]))}) as j
    where j.value ->> 0 = ${type} and j.value ->> 1 = ${id})`;
}

export type SyncLibraryState = "idle" | "downloading" | "complete";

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

export function storedGroupVersions(db: ZoteroDatabase): Map<number, number> {
  return new Map(
    db
      .all<{ groupID: number; version: number }>(
        sql`select groupID, version from groups`,
      )
      .map((row) => [Number(row.groupID), Number(row.version)]),
  );
}

export function stageAccount(
  db: ZoteroDatabase,
  { userID, username }: ReplicaAccount,
): boolean {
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
    return false;
  }
  db.run(
    sql`insert into replicaSyncAccount (account, userID, username) values (1, ${userID}, ${username})
      on conflict (account) do update set userID = excluded.userID, username = excluded.username`,
  );
  return true;
}

function commitAccount(db: ZoteroDatabase): void {
  const account = db.get<{ userID: number; username: string }>(
    sql`select userID, username from replicaSyncAccount where account = 1`,
  );
  if (!account) return;
  writeReplicaAccount(db, {
    userID: Number(account.userID),
    username: account.username,
  });
  db.run(sql`delete from replicaSyncAccount`);
}

export interface LibraryPass {
  readonly library: RemoteLibrary;
  readonly sinceVersion: number;
  readonly targetVersion: number;
  readonly notesAccess?: boolean;
}

export function comparesInFull(
  db: ZoteroDatabase,
  library: RemoteLibrary,
): boolean {
  const libraryID = localLibraryID(db, library);
  return (
    libraryID !== undefined &&
    db.get(
      sql`select 1 from replicaSyncMeta where key = ${compareKey(libraryID)}`,
    ) !== undefined
  );
}

function consumeCompareMark(db: ZoteroDatabase, libraryID: number): void {
  db.run(sql`delete from replicaSyncMeta where key = ${compareKey(libraryID)}`);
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
  { library, sinceVersion, targetVersion, notesAccess = true }: LibraryPass,
): void {
  db.run(
    sql`insert into replicaSyncLibraries (libraryType, remoteID, state, sinceVersion, targetVersion, targetNotesAccess)
      values (${library.type}, ${library.id}, 'downloading', ${sinceVersion}, ${targetVersion}, ${notesAccess ? 1 : 0})
      on conflict (libraryType, remoteID) do update set state = 'downloading', sinceVersion = excluded.sinceVersion,
        targetVersion = excluded.targetVersion, targetNotesAccess = excluded.targetNotesAccess`,
  );
}

export function completeLibraryPass(
  db: ZoteroDatabase,
  library: RemoteLibrary,
): void {
  db.run(
    sql`update replicaSyncLibraries set state = 'complete' where ${where(library)}`,
  );
}

const GROUP_LAST_READ = regex(
  "^lastRead_g(?<groupID>[0-9]+)_(?<key>[A-Z0-9]{8})$",
);

export function isGroupLastReadSetting(key: string): boolean {
  return GROUP_LAST_READ.test(key);
}

export function stageSettings(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  settings: Readonly<Record<string, number | null>>,
): void {
  for (const slice of waves(Object.entries(settings)))
    db.run(
      sql`insert into replicaSyncSettings (libraryType, remoteID, key, value)
        select ${library.type}, ${library.id}, value ->> 0, value ->> 1 from json_each(${json(slice)}) where true
        on conflict (libraryType, remoteID, key) do update set value = excluded.value`,
    );
}

const settingsOf = (library: RemoteLibrary) =>
  sql`delete from replicaSyncSettings where ${where(library)} and key in (
    select key from replicaSyncSettings where ${where(library)} limit ${WAVE_SIZE})`;

export function replaceStagedSettings(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  settings: Readonly<Record<string, number | null>>,
): void {
  db.transaction(() => {
    drain(sliced(db, settingsOf(library)));
    stageSettings(db, library, settings);
  });
}

export function storedGroupLastReadSettings(db: ZoteroDatabase): string[] {
  return db
    .all<{ key: string }>(
      sql`select key from replicaSyncReadTimes order by key`,
    )
    .map((row) => row.key);
}

function* commitReadTimes(
  db: ZoteroDatabase,
  library: RemoteLibrary,
): Generator<void, number> {
  let changed = 0;
  for (;;) {
    const slice = json(
      db
        .all<{ key: string; value: number | null }>(
          sql`delete from replicaSyncSettings where ${where(library)} and key in (
            select key from replicaSyncSettings where ${where(library)} order by key limit ${WAVE_SIZE})
            returning key, value`,
        )
        .map((row) => [row.key, row.value]),
    );
    yield;
    if (slice === "[]") return changed;
    const keys = db
      .all<{ key: string }>(
        sql`delete from replicaSyncReadTimes where key in (
          select value ->> 0 from json_each(${slice}) where coalesce(value ->> 1, 0) = 0)
          returning key`,
      )
      .map((row) => row.key);
    yield;
    for (const row of db.all<{ key: string }>(
      sql`insert into replicaSyncReadTimes (key, lastRead)
        select value ->> 0, value ->> 1 from json_each(${slice}) where coalesce(value ->> 1, 0) != 0
        on conflict (key) do update set lastRead = excluded.lastRead where lastRead is not excluded.lastRead
        returning key`,
    ))
      keys.push(row.key);
    yield;
    changed += yield* applyReadTimes(db, { keys, itemIDs: [] });
  }
}

function* applyReadTimes(
  db: ZoteroDatabase,
  { keys, itemIDs }: { keys: readonly string[]; itemIDs: readonly number[] },
): Generator<void, number> {
  const attachments = new Set(itemIDs);
  const named = keys.flatMap((key) => {
    const match = GROUP_LAST_READ.exec(key);
    return match ? [[Number(match.groups.groupID), match.groups.key]] : [];
  });
  for (const slice of waves(named)) {
    for (const row of db.all<{ id: number }>(
      sql`select i.itemID as id from json_each(${json(slice)}) as j
        cross join groups as g on g.groupID = j.value ->> 0
        cross join items as i on i.libraryID = g.libraryID and i.key = j.value ->> 1`,
    ))
      attachments.add(Number(row.id));
    yield;
  }
  let changed = 0;
  const parents = new Set<number>();
  for (const slice of waves([...attachments])) {
    const rows = db.all<{ parentItemID: number | null }>(
      sql`update itemAttachments set lastRead = setting.lastRead
        from (
          select a.itemID, r.lastRead from json_each(${json(slice)}) as j
          cross join itemAttachments as a on a.itemID = j.value
          cross join items as i on i.itemID = a.itemID
          cross join groups as g on g.libraryID = i.libraryID
          left join replicaSyncReadTimes as r on r.key = 'lastRead_g' || g.groupID || '_' || i.key
        ) as setting
        where itemAttachments.itemID = setting.itemID
          and itemAttachments.lastRead is not setting.lastRead
        returning parentItemID`,
    );
    yield;
    changed += rows.length;
    for (const { parentItemID } of rows)
      if (parentItemID !== null) parents.add(Number(parentItemID));
  }
  if (parents.size > 0 && hasTable(db, "itemIndexItems"))
    yield* refreshActivity(db, [...parents]);
  return changed;
}

export const DEFAULT_REPLICA_LOCALE = "en-US";

export class ReplicaLanguageMismatch extends Error {
  override readonly name = "ReplicaLanguageMismatch";
  readonly recorded: string;
  readonly asked: string;
  constructor(recorded: string, asked: string) {
    super(
      `The replica holds dates read in ${recorded}, and the sync asks for ${asked}`,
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

export function recordLocale(
  db: ZoteroDatabase,
  asked: string | undefined,
): string {
  const recorded = replicaLocale(db);
  if (recorded !== null && asked !== undefined && asked !== recorded)
    throw new ReplicaLanguageMismatch(recorded, asked);
  const locale = recorded ?? asked ?? DEFAULT_REPLICA_LOCALE;
  if (recorded === null)
    db.run(
      sql`insert into replicaSyncMeta (key, value) values ('zoteroLocale', ${locale})`,
    );
  return locale;
}

export function storedAccountUserID(db: ZoteroDatabase): number | undefined {
  const row = db.get<{ userID: unknown }>(
    sql`select userID from replicaSyncAccount where account = 1
      union all select value from settings where setting = 'account' and key = 'userID' limit 1`,
  );
  return row === undefined ? undefined : Number(row.userID);
}

export function committedLibraries(
  db: ZoteroDatabase,
  userID: number,
): RemoteLibrary[] {
  const user: RemoteLibrary = { type: "user", id: userID };
  return [
    ...((committedVersion(db, user) ?? 0) > 0 ||
    db.get(sql`select 1 from replicaSyncLibraries where ${where(user)}`) !==
      undefined
      ? [user]
      : []),
    ...[...storedGroupVersions(db).keys()].map((id): RemoteLibrary => ({
      type: "group",
      id,
    })),
  ];
}

export interface ListedLibrary extends RemoteLibrary {
  readonly notesAccess: boolean;
}

export function reconcileStagedLibraries(
  db: ZoteroDatabase,
  listed: readonly ListedLibrary[],
): void {
  const unread = sql`select libraryType, remoteID from replicaSyncLibraries l
    where libraryType = 'group' and ${unlisted(listed, sql`l.libraryType`, sql`l.remoteID`)}
    and not exists (select 1 from groups g where g.groupID = l.remoteID)`;
  db.transaction(() => {
    for (const table of ["replicaSyncSettings", "replicaSyncLibraries"]) {
      db.run(
        sql`delete from ${sql.identifier(table)} where (libraryType, remoteID) in (${unread})`,
      );
    }
    db.run(
      sql`update replicaSyncLibraries set state = 'idle', targetVersion = null, targetNotesAccess = null
        where state != 'idle' and ${unlisted(listed, sql`libraryType`, sql`remoteID`)}`,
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

export interface ReplicaCommit {
  readonly libraries: readonly SyncLibraryStatus[];
  readonly zoteroLocale: string | null;
  readonly account: ZoteroUserIdentity;
}

interface CommittedLibraryRow {
  readonly libraryType: "user" | "group";
  readonly remoteID: number;
  readonly state: SyncLibraryState;
  readonly sinceVersion: number;
  readonly targetVersion: number | null;
  readonly lastSync: number | null;
  readonly committedVersion: number | null;
  readonly deferred: number;
  readonly skipped: number;
}

export function readReplicaCommit(db: ZoteroDatabase): ReplicaCommit {
  const row = db.get<{
    libraries: string;
    zoteroLocale: string | null;
    account: string;
  }>(
    sql`select
      (select json_group_array(json_object(
        'libraryType', s.libraryType,
        'remoteID', s.remoteID,
        'state', s.state,
        'sinceVersion', s.sinceVersion,
        'targetVersion', s.targetVersion,
        'lastSync', s.lastSync,
        'committedVersion', (select l.version from libraries as l where l.libraryID = s.libraryID),
        'deferred', (select count(*) from replicaPending as o where o.libraryID = s.libraryID),
        'skipped', (select count(*) from replicaSkipped as o where o.libraryID = s.libraryID)))
        from (select r.*, case r.libraryType when 'user' then ${USER_LIBRARY_ID}
          else (select g.libraryID from groups as g where g.groupID = r.remoteID) end as libraryID
          from replicaSyncLibraries as r) as s) as libraries,
      (select value from replicaSyncMeta where key = 'zoteroLocale') as zoteroLocale,
      (select json_group_array(json_object('key', key, 'value', value)) from settings
        where setting = 'account' and key in ('userID', 'localUserKey', 'username')) as account`,
  )!;
  const libraries = (JSON.parse(row.libraries) as CommittedLibraryRow[])
    .map((library): SyncLibraryStatus => ({
      library: { type: library.libraryType, id: library.remoteID },
      state: library.state,
      sinceVersion: library.sinceVersion,
      targetVersion: library.targetVersion,
      committedVersion: library.committedVersion,
      lastSync:
        library.lastSync === null
          ? null
          : Temporal.Instant.fromEpochMilliseconds(library.lastSync),
      retained: { deferred: library.deferred, skipped: library.skipped },
    }))
    .toSorted(
      (a, b) =>
        b.library.type.localeCompare(a.library.type) ||
        a.library.id - b.library.id,
    );
  return {
    libraries,
    zoteroLocale: row.zoteroLocale,
    account: zoteroIdentityOf(
      JSON.parse(row.account) as { key: string; value: unknown }[],
    ),
  };
}

export function readSyncStatus(db: ZoteroDatabase): SyncLibraryStatus[] {
  return [...readReplicaCommit(db).libraries];
}

function* commitPass(
  db: ZoteroDatabase,
  {
    library,
    libraryID,
    targetVersion,
    notesAccess,
    now,
  }: {
    library: RemoteLibrary;
    libraryID: number;
    targetVersion: number;
    notesAccess: boolean | null;
    now: Temporal.Instant;
  },
): Generator<void, number> {
  const changed =
    library.type === "user" ? yield* commitReadTimes(db, library) : 0;
  db.run(
    sql`update libraries set version = ${targetVersion}, lastSync = ${Math.floor(now.epochMilliseconds / 1000)} where libraryID = ${libraryID}`,
  );
  yield;
  db.run(
    sql`insert into replicaSyncLibraries (libraryType, remoteID, state, sinceVersion, notesAccess, lastSync)
      values (${library.type}, ${library.id}, 'idle', ${targetVersion}, ${notesAccess === null ? null : notesAccess ? 1 : 0}, ${now.epochMilliseconds})
      on conflict (libraryType, remoteID) do update set state = 'idle', sinceVersion = excluded.sinceVersion,
        targetVersion = null, notesAccess = coalesce(excluded.notesAccess, notesAccess), targetNotesAccess = null,
        lastSync = excluded.lastSync`,
  );
  yield;
  return changed;
}

export function* commitBuildPasses(
  db: ZoteroDatabase,
  { now, reconciled }: { now: Temporal.Instant; reconciled: boolean },
): Generator<void> {
  commitAccount(db);
  yield;
  const passes = db.all<{
    libraryType: "user" | "group";
    remoteID: number;
    targetVersion: number;
    targetNotesAccess: number | null;
  }>(
    sql`select libraryType, remoteID, targetVersion, targetNotesAccess from replicaSyncLibraries where state = 'complete'`,
  );
  for (const pass of passes) {
    const library = { type: pass.libraryType, id: Number(pass.remoteID) };
    const libraryID = localLibraryID(db, library);
    if (libraryID === undefined) continue;
    yield* commitPass(db, {
      library,
      libraryID,
      targetVersion: Number(pass.targetVersion),
      notesAccess:
        pass.targetNotesAccess === null
          ? null
          : Number(pass.targetNotesAccess) === 1,
      now,
    });
  }
  if (!reconciled)
    db.run(
      sql`insert or replace into replicaSyncMeta (key, value) values (${CLOSED_KEY}, 1)`,
    );
}

export interface AppliedLibrary {
  readonly library: RemoteLibrary;
  readonly outcome: "applied" | "removed";
  readonly version: number | null;
  readonly applied: number;
  readonly removed: number;
  readonly changed: boolean;
  readonly pending: readonly ReplicaProblem[];
  readonly skipped: readonly ReplicaProblem[];
}

export interface ApplyStep {
  readonly applied: number;
  readonly total: number;
  readonly commit?: boolean;
}

export interface BuiltLibrary {
  readonly library: RemoteLibrary;
  readonly version: number;
  readonly report: WaveReport;
}

function unpublishable(
  db: ZoteroDatabase,
  listed: readonly RemoteLibrary[],
): RemoteLibrary[] {
  return db
    .all<{ libraryType: "user" | "group"; remoteID: number }>(
      sql`select libraryType, remoteID from replicaSyncLibraries as l
        where state <> 'complete' or ${unlisted(listed, sql`l.libraryType`, sql`l.remoteID`)}
      union select 'group', g.groupID from groups as g
        where ${unlisted(listed, sql`'group'`, sql`g.groupID`)} or not exists (select 1 from replicaSyncLibraries as l
          where l.libraryType = 'group' and l.remoteID = g.groupID and l.state = 'complete')`,
    )
    .map((row) => ({ type: row.libraryType, id: Number(row.remoteID) }));
}

export function* closeSteps(
  db: ZoteroDatabase,
  built: readonly BuiltLibrary[],
  {
    now,
    listed,
  }: {
    readonly now: Temporal.Instant;
    readonly listed: readonly RemoteLibrary[] | null;
  },
): Generator<ApplyStep | void, AppliedLibrary[]> {
  const items = Number(
    db.get<{ n: number }>(sql`select count(*) as n from items`)!.n,
  );
  const ranges = Math.floor(items / SEARCH_RANGE) + 1;
  const progress = { applied: 0, total: ranges + 2 + ACTIVITY_COMMITS };
  yield { ...progress };
  const removed: AppliedLibrary[] = [];
  const doomed =
    listed !== null && hasTable(db, "replicaBuildMembers")
      ? unpublishable(db, listed)
      : [];
  if (doomed.length > 0) {
    const writer = new ReplicaWriter(db, "build");
    for (const library of doomed)
      removed.push(
        yield* removeLibrarySteps(db, writer, { library, progress }),
      );
    yield { ...progress, commit: true };
  }
  for (const commit of closeBuild(db, (tx) =>
    commitBuildPasses(tx, { now, reconciled: listed !== null }),
  )) {
    if (!commit) {
      yield;
      continue;
    }
    progress.applied = Math.min(progress.applied + 1, progress.total);
    yield { ...progress, commit: true };
  }
  return [
    ...built
      .filter(
        ({ library }) => !doomed.some((gone) => sameLibrary(gone, library)),
      )
      .map(({ library, version, report }): AppliedLibrary => ({
        library,
        outcome: "applied",
        version,
        applied: report.written,
        removed: report.removed,
        changed: true,
        pending: report.pending,
        skipped: report.skipped,
      })),
    ...removed,
  ];
}

export type InboxList =
  | "collections"
  | "items"
  | "deletedItems"
  | "deletedCollections";

export function clearInbox(db: ZoteroDatabase, library?: RemoteLibrary): void {
  db.run(
    library === undefined
      ? sql`delete from replicaInbox`
      : sql`delete from replicaInbox where ${where(library)}`,
  );
}

export function appendInbox(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  { list, values }: { list: InboxList; values: readonly unknown[] },
): void {
  db.run(
    sql`insert into replicaInbox (libraryType, remoteID, list, json) values (${library.type}, ${library.id}, ${list}, ${json(values)})`,
  );
}

function firstInboxRow(db: ZoteroDatabase, library: RemoteLibrary) {
  const row = db.get<{ seq: number; list: InboxList; json: string }>(
    sql`select seq, list, json from replicaInbox where ${where(library)} order by seq limit 1`,
  );
  return row === undefined
    ? undefined
    : {
        seq: Number(row.seq),
        list: row.list,
        values: JSON.parse(row.json) as unknown[],
      };
}

export interface LibraryChanges {
  readonly library: RemoteLibrary;
  readonly group?: WebApiGroup;
  readonly targetVersion: number;
  readonly notesAccess: boolean;
  readonly records: number;
}

export interface DeltaSync {
  readonly libraries: readonly LibraryChanges[];
  readonly removed: readonly RemoteLibrary[];
}

export interface DeltaOptions extends WriterOptions {
  readonly now: Temporal.Instant;
  readonly replacesLocale?: boolean;
  readonly reconciled?: boolean;
}

function inboxSteps(
  db: ZoteroDatabase,
  writer: ReplicaWriter,
  {
    libraryID,
    list,
    values,
    report,
  }: {
    libraryID: number;
    list: InboxList;
    values: unknown[];
    report: WaveReport;
  },
): Generator<void, WaveReport> {
  switch (list) {
    case "collections":
      return writer.wave(
        db,
        { libraryID, collections: values as WebApiCollection[] },
        { report },
      );
    case "items":
      return writer.wave(
        db,
        { libraryID, items: values as WebApiItem[] },
        { report },
      );
    default: {
      const keys: LibraryKeys =
        list === "deletedItems"
          ? { libraryID, items: values as string[] }
          : { libraryID, collections: values as string[] };
      return writer.remove(db, keys, { report });
    }
  }
}

export function* deltaSteps(
  db: ZoteroDatabase,
  sync: DeltaSync,
  {
    locale: asked,
    replacesLocale = false,
    reconciled = true,
    ...options
  }: DeltaOptions,
): Generator<ApplyStep | void, AppliedLibrary[]> {
  const total = sync.libraries.reduce(
    (sum, changes) => sum + changes.records,
    0,
  );
  if (replacesLocale && asked !== undefined) {
    db.run(sql`delete from replicaSyncMeta where key = 'zoteroLocale'`);
    yield { applied: 0, total };
  }
  const locale = recordLocale(db, asked);
  yield { applied: 0, total };
  commitAccount(db);
  yield { applied: 0, total };
  const writer = new ReplicaWriter(db, "delta", { ...options, locale });
  const progress = { applied: 0, total };
  yield { ...progress };
  const results: AppliedLibrary[] = [];
  for (const library of sync.removed)
    results.push(yield* removeLibrarySteps(db, writer, { library, progress }));
  if (reconciled) {
    db.run(sql`delete from replicaSyncMeta where key = ${CLOSED_KEY}`);
    yield;
  }
  let readTimes = 0;
  for (const changes of sync.libraries) {
    const { library, group } = changes;
    const renamed = group !== undefined && groupRecordDiffers(db, group);
    const libraryID = libraryIDOf(db, library, group);
    const report = emptyReport();
    consumeCompareMark(db, libraryID);
    yield { ...progress };
    for (;;) {
      const row = firstInboxRow(db, library);
      yield { ...progress };
      if (row === undefined) break;
      const { seq, list, values } = row;
      yield* inboxSteps(db, writer, { libraryID, list, values, report });
      db.run(sql`delete from replicaInbox where seq = ${seq}`);
      progress.applied += values.length;
      yield { ...progress };
      readTimes += yield* applyReadTimes(db, {
        keys: [],
        itemIDs: yield* writer.finish(db),
      });
    }
    yield* writer.closePass(db, libraryID, { report });
    readTimes += yield* commitPass(db, {
      library,
      libraryID,
      targetVersion: changes.targetVersion,
      notesAccess: changes.notesAccess,
      now: options.now,
    });
    const { written: applied, removed } = report;
    results.push({
      library,
      outcome: "applied",
      version: changes.targetVersion,
      applied,
      removed,
      changed: renamed || applied > 0 || removed > 0,
      pending: report.pending,
      skipped: report.skipped,
    });
  }
  if (results.some((result) => result.outcome === "applied")) {
    const changed = readTimes;
    const owner = Math.max(
      results.findIndex((result) => result.library.type === "user"),
      0,
    );
    const owned = results[owner];
    if (changed > 0 && owned)
      results[owner] = {
        ...owned,
        applied: owned.applied + changed,
        changed: true,
      };
  }
  return results;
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

export function* removeLibrarySteps(
  db: ZoteroDatabase,
  writer: ReplicaWriter,
  {
    library,
    progress = { applied: 0, total: 0 },
  }: {
    library: RemoteLibrary;
    progress?: { applied: number; total: number };
  },
): Generator<ApplyStep | void, AppliedLibrary> {
  const libraryID = localLibraryID(db, library);
  let removed = 0;
  if (libraryID !== undefined) {
    for (const [table, kind] of [
      ["items", "items"],
      ["collections", "collections"],
    ] as const) {
      for (;;) {
        const keys = db
          .all<{ key: string }>(
            sql`select key from ${sql.identifier(table)} where libraryID = ${libraryID} limit ${WAVE_SIZE}`,
          )
          .map((row) => row.key);
        yield { ...progress };
        if (keys.length === 0) break;
        const report = yield* writer.remove(db, { libraryID, [kind]: keys });
        removed += report.removed;
      }
    }
    yield* sliced(
      db,
      sql`delete from replicaPending where libraryID = ${libraryID} and (objectType, key) in (
        select objectType, key from replicaPending where libraryID = ${libraryID} limit ${WAVE_SIZE})`,
    );
    yield* sliced(
      db,
      sql`delete from replicaSkipped where libraryID = ${libraryID} and key in (
        select key from replicaSkipped where libraryID = ${libraryID} limit ${WAVE_SIZE})`,
    );
    consumeCompareMark(db, libraryID);
    if (library.type === "group") {
      db.run(sql`delete from groups where groupID = ${library.id}`);
      db.run(sql`delete from libraries where libraryID = ${libraryID}`);
    } else {
      for (;;) {
        const keys = db
          .all<{ key: string }>(
            sql`delete from replicaSyncReadTimes where key in (
              select key from replicaSyncReadTimes limit ${WAVE_SIZE}) returning key`,
          )
          .map((row) => row.key);
        yield;
        if (keys.length === 0) break;
        yield* applyReadTimes(db, { keys, itemIDs: [] });
      }
      db.run(
        sql`update libraries set version = 0, lastSync = 0 where libraryID = ${USER_LIBRARY_ID}`,
      );
    }
    yield { ...progress };
  }
  yield* sliced(db, settingsOf(library));
  db.run(sql`delete from replicaSyncLibraries where ${where(library)}`);
  writer.reload(db);
  return {
    library,
    outcome: "removed",
    version: null,
    applied: 0,
    removed,
    changed: true,
    pending: [],
    skipped: [],
  };
}
