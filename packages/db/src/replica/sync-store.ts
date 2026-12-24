import type { ZoteroDatabase, ZoteroWriteDatabase } from "#client/database.ts";
import type { ZoteroUserIdentity } from "#queries/account.ts";

import { regex } from "@zotlit/config/regex";
import { parseJson } from "@zotlit/sqlite";
import type {
  Collection as WebApiCollection,
  Group as WebApiGroup,
  Item as WebApiItem,
} from "@zotlit/zotero-api";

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
import { accountSettings } from "./sql/accountSettings.sql";
import { accountUserID } from "./sql/accountUserID.sql";
import { applyReadTimes } from "./sql/applyReadTimes.sql";
import { beginPass } from "./sql/beginPass.sql";
import { clearLibraryInbox } from "./sql/clearLibraryInbox.sql";
import { clearReadTimes } from "./sql/clearReadTimes.sql";
import { clearStagedAccount } from "./sql/clearStagedAccount.sql";
import { completePass } from "./sql/completePass.sql";
import { completePasses } from "./sql/completePasses.sql";
import { deleteGroup } from "./sql/deleteGroup.sql";
import { deleteInbox } from "./sql/deleteInbox.sql";
import { deleteLibrary } from "./sql/deleteLibrary.sql";
import { deletePass } from "./sql/deletePass.sql";
import { deletePendingSlice } from "./sql/deletePendingSlice.sql";
import { deleteSettings } from "./sql/deleteSettings.sql";
import { deleteSkippedSlice } from "./sql/deleteSkippedSlice.sql";
import { deleteSyncMeta } from "./sql/deleteSyncMeta.sql";
import { deleteUnlistedPasses } from "./sql/deleteUnlistedPasses.sql";
import { deleteUnlistedSettings } from "./sql/deleteUnlistedSettings.sql";
import { endPass } from "./sql/endPass.sql";
import { firstInbox } from "./sql/firstInbox.sql";
import { groupAttachments } from "./sql/groupAttachments.sql";
import { groupTexts } from "./sql/groupTexts.sql";
import { groupVersions } from "./sql/groupVersions.sql";
import { idleUnlistedPasses } from "./sql/idleUnlistedPasses.sql";
import { itemCount } from "./sql/itemCount.sql";
import { libraryVersion } from "./sql/libraryVersion.sql";
import { readTimeKeys } from "./sql/readTimeKeys.sql";
import { recordSync } from "./sql/recordSync.sql";
import { reopenPasses } from "./sql/reopenPasses.sql";
import { replicaCommit } from "./sql/replicaCommit.sql";
import { someCollectionKeys } from "./sql/someCollectionKeys.sql";
import { someItemKeys } from "./sql/someItemKeys.sql";
import { stagedAccount } from "./sql/stagedAccount.sql";
import { stageSyncAccount } from "./sql/stageSyncAccount.sql";
import { stageSyncSettings } from "./sql/stageSyncSettings.sql";
import { syncMetaValue } from "./sql/syncMetaValue.sql";
import { syncNotesAccess } from "./sql/syncNotesAccess.sql";
import { takeReadTimes } from "./sql/takeReadTimes.sql";
import { takeSettings } from "./sql/takeSettings.sql";
import { unpublishableLibraries } from "./sql/unpublishableLibraries.sql";
import { writeInbox } from "./sql/writeInbox.sql";
import { writeLibraryVersion } from "./sql/writeLibraryVersion.sql";
import { writeReadTimes } from "./sql/writeReadTimes.sql";
import { writeSyncMeta } from "./sql/writeSyncMeta.sql";
import { WAVE_SIZE, waves } from "./wave.ts";
import type { LibraryKeys, WaveReport, WriterOptions } from "./writer.ts";
import {
  compareKey,
  drain,
  emptyReport,
  json,
  refreshActivity,
  ReplicaWriter,
  repeatUntilUnchanged,
} from "./writer.ts";

import { USER_LIBRARY_ID } from "#lib/constants.ts";
import { zoteroIdentityOf } from "#queries/account.ts";
import { hasTable } from "#search/index-tables.ts";

export interface RemoteLibrary {
  readonly type: "user" | "group";
  readonly id: number;
}

export const sameLibrary = (a: RemoteLibrary, b: RemoteLibrary) =>
  a.type === b.type && a.id === b.id;

const listedKeys = (listed: readonly RemoteLibrary[]) =>
  json(listed.map(({ type, id }) => [type, id]));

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

export function committedVersion(
  db: ZoteroDatabase,
  library: RemoteLibrary,
): number | null {
  const libraryID = localLibraryID(db, library);
  if (libraryID === undefined) return null;
  return db.get(libraryVersion({ libraryID }))?.version ?? null;
}

export function storedGroupVersions(db: ZoteroDatabase): Map<number, number> {
  return new Map(
    db.all(groupVersions()).map(({ groupID, version }) => [groupID, version]),
  );
}

export function stageAccount(
  db: ZoteroDatabase,
  { userID, username }: ReplicaAccount,
): boolean {
  const stored = new Map(
    db.all(accountSettings()).map(({ key, value }) => [key, String(value)]),
  );
  if (
    stored.get("userID") === String(userID) &&
    stored.get("username") === username
  ) {
    db.run(clearStagedAccount());
    return false;
  }
  db.run(stageSyncAccount({ userID, username }));
  return true;
}

function commitAccount(db: ZoteroDatabase): void {
  const account = db.get(stagedAccount());
  if (!account) return;
  writeReplicaAccount(db, account);
  db.run(clearStagedAccount());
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
    db.get(syncMetaValue({ key: compareKey(libraryID) })) !== undefined
  );
}

function consumeCompareMark(db: ZoteroDatabase, libraryID: number): void {
  db.run(deleteSyncMeta({ key: compareKey(libraryID) }));
}

export function committedNotesAccess(
  db: ZoteroDatabase,
  library: RemoteLibrary,
): boolean | null {
  const notesAccess = db.get(syncNotesAccess(library))?.notesAccess ?? null;
  return notesAccess === null ? null : notesAccess === 1;
}

export function beginLibraryPass(
  db: ZoteroDatabase,
  { library, sinceVersion, targetVersion, notesAccess = true }: LibraryPass,
): void {
  db.run(
    beginPass({
      ...library,
      sinceVersion,
      targetVersion,
      notesAccess: notesAccess ? 1 : 0,
    }),
  );
}

export function completeLibraryPass(
  db: ZoteroDatabase,
  library: RemoteLibrary,
): void {
  db.run(completePass(library));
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
    db.run(stageSyncSettings({ ...library, rows: json(slice) }));
}

const settingsOf = (library: RemoteLibrary) =>
  deleteSettings({ ...library, limit: WAVE_SIZE });

export function replaceStagedSettings(
  db: ZoteroWriteDatabase,
  library: RemoteLibrary,
  settings: Readonly<Record<string, number | null>>,
): void {
  db.transaction(() => {
    drain(repeatUntilUnchanged(db, settingsOf(library)));
    stageSettings(db, library, settings);
  });
}

export function storedGroupLastReadSettings(db: ZoteroDatabase): string[] {
  return db.all(readTimeKeys()).map(({ key }) => key);
}

function* commitReadTimes(
  db: ZoteroDatabase,
  library: RemoteLibrary,
): Generator<void, number> {
  let changed = 0;
  for (;;) {
    const slice = json(
      db
        .all(takeSettings({ ...library, limit: WAVE_SIZE }))
        .map((row) => [row.key, row.value]),
    );
    yield;
    if (slice === "[]") return changed;
    const keys = db.all(clearReadTimes({ rows: slice }));
    yield;
    keys.push(...db.all(writeReadTimes({ rows: slice })));
    yield;
    changed += yield* readTimeSteps(db, {
      keys: keys.map(({ key }) => key),
      itemIDs: [],
    });
  }
}

function* readTimeSteps(
  db: ZoteroDatabase,
  { keys, itemIDs }: { keys: readonly string[]; itemIDs: readonly number[] },
): Generator<void, number> {
  const attachments = new Set(itemIDs);
  const named = keys.flatMap((key) => {
    const match = GROUP_LAST_READ.exec(key);
    return match ? [[Number(match.groups.groupID), match.groups.key]] : [];
  });
  for (const slice of waves(named)) {
    for (const { itemID } of db.all(groupAttachments({ keys: json(slice) })))
      attachments.add(itemID);
    yield;
  }
  let changed = 0;
  const parents = new Set<number>();
  for (const slice of waves([...attachments])) {
    const rows = db.all(applyReadTimes({ itemIDs: json(slice) }));
    yield;
    changed += rows.length;
    for (const { parentItemID } of rows)
      if (parentItemID !== null) parents.add(parentItemID);
  }
  if (parents.size > 0 && hasTable(db, "itemIndexItems"))
    yield* refreshActivity(db, [...parents]);
  return changed;
}

const LOCALE_KEY = "zoteroLocale";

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
  return db.get(syncMetaValue({ key: LOCALE_KEY }))?.value ?? null;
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
    db.run(writeSyncMeta({ key: LOCALE_KEY, value: locale }));
  return locale;
}

export function storedAccountUserID(db: ZoteroDatabase): number | undefined {
  const row = db.get(accountUserID());
  return row === undefined ? undefined : Number(row.userID);
}

export function committedLibraries(
  db: ZoteroDatabase,
  userID: number,
): RemoteLibrary[] {
  const user: RemoteLibrary = { type: "user", id: userID };
  return [
    ...((committedVersion(db, user) ?? 0) > 0 ||
    db.get(syncNotesAccess(user)) !== undefined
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
  db: ZoteroWriteDatabase,
  listed: readonly ListedLibrary[],
): void {
  const listing = { listed: listedKeys(listed) };
  db.transaction(() => {
    db.run(deleteUnlistedSettings(listing));
    db.run(deleteUnlistedPasses(listing));
    db.run(idleUnlistedPasses(listing));
    db.run(reopenPasses());
  });
}

export function recordUnchanged(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  now: Temporal.Instant,
): void {
  db.run(recordSync({ ...library, lastSync: now.epochMilliseconds }));
}

export interface ReplicaCommit {
  readonly libraries: readonly SyncLibraryStatus[];
  readonly groupVersions: Readonly<Record<string, number>>;
  readonly zoteroLocale: string | null;
  readonly account: ZoteroUserIdentity;
}

export function readReplicaCommit(db: ZoteroDatabase): ReplicaCommit {
  const row = db.get(replicaCommit({ userLibraryID: USER_LIBRARY_ID }))!;
  const libraries = parseJson(row.libraries)
    .map((library): SyncLibraryStatus => ({
      library: { type: library.libraryType, id: library.remoteID },
      state: library.state as SyncLibraryState,
      sinceVersion: library.sinceVersion,
      targetVersion: library.targetVersion,
      committedVersion: library.committedVersion,
      lastSync:
        library.lastSync === null
          ? null
          : Temporal.Instant.fromEpochMilliseconds(library.lastSync),
      retained: { deferred: library.deferred, skipped: library.skipped },
    }))
    .toSorted((a, b) =>
      b.library.type.localeCompare(a.library.type) !== 0
        ? b.library.type.localeCompare(a.library.type)
        : a.library.id - b.library.id,
    );
  return {
    libraries,
    groupVersions: Object.fromEntries(
      parseJson(row.groupVersions).map(({ groupID, version }) => [
        groupID,
        version,
      ]),
    ),
    zoteroLocale: row.zoteroLocale,
    account: zoteroIdentityOf(parseJson(row.account)),
  };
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
    writeLibraryVersion({
      libraryID,
      version: targetVersion,
      lastSync: Math.floor(now.epochMilliseconds / 1000),
    }),
  );
  yield;
  db.run(
    endPass({
      ...library,
      version: targetVersion,
      notesAccess: notesAccess === null ? null : notesAccess ? 1 : 0,
      lastSync: now.epochMilliseconds,
    }),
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
  for (const pass of db.all(completePasses())) {
    const library = { type: pass.libraryType, id: pass.remoteID };
    const libraryID = localLibraryID(db, library);
    if (libraryID === undefined) continue;
    yield* commitPass(db, {
      library,
      libraryID,
      targetVersion: pass.targetVersion!,
      notesAccess:
        pass.targetNotesAccess === null ? null : pass.targetNotesAccess === 1,
      now,
    });
  }
  if (!reconciled) db.run(writeSyncMeta({ key: CLOSED_KEY, value: "1" }));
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
    .all(unpublishableLibraries({ listed: listedKeys(listed) }))
    .map(({ libraryType, remoteID }) => ({ type: libraryType, id: remoteID }));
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
  const ranges = Math.floor(db.get(itemCount())!.count / SEARCH_RANGE) + 1;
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
      ? "delete from replicaInbox"
      : clearLibraryInbox(library),
  );
}

export function appendInbox(
  db: ZoteroDatabase,
  library: RemoteLibrary,
  { list, values }: { list: InboxList; values: readonly unknown[] },
): void {
  db.run(writeInbox({ ...library, list, json: json(values) }));
}

function firstInboxRow(db: ZoteroDatabase, library: RemoteLibrary) {
  const row = db.get(firstInbox(library));
  return (
    row && {
      seq: row.seq,
      list: row.list as InboxList,
      values: JSON.parse(row.json) as unknown[],
    }
  );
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
  { locale: asked, reconciled = true, ...options }: DeltaOptions,
): Generator<ApplyStep | void, AppliedLibrary[]> {
  const total = sync.libraries.reduce(
    (sum, changes) => sum + changes.records,
    0,
  );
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
    db.run(deleteSyncMeta({ key: CLOSED_KEY }));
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
      db.run(deleteInbox({ seq }));
      progress.applied += values.length;
      yield { ...progress };
      readTimes += yield* readTimeSteps(db, {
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
  const stored = db.get(groupTexts({ groupID: group.id }));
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
    const slice = { libraryID, limit: WAVE_SIZE };
    for (const [kind, someKeys] of [
      ["items", someItemKeys],
      ["collections", someCollectionKeys],
    ] as const) {
      for (;;) {
        const keys = db.all(someKeys(slice)).map((row) => row.key);
        yield { ...progress };
        if (keys.length === 0) break;
        const report = yield* writer.remove(db, { libraryID, [kind]: keys });
        removed += report.removed;
      }
    }
    yield* repeatUntilUnchanged(db, deletePendingSlice(slice));
    yield* repeatUntilUnchanged(db, deleteSkippedSlice(slice));
    consumeCompareMark(db, libraryID);
    if (library.type === "group") {
      db.run(deleteGroup({ groupID: library.id }));
      db.run(deleteLibrary({ libraryID }));
    } else {
      for (;;) {
        const keys = db
          .all(takeReadTimes({ limit: WAVE_SIZE }))
          .map((row) => row.key);
        yield;
        if (keys.length === 0) break;
        yield* readTimeSteps(db, { keys, itemIDs: [] });
      }
      db.run(writeLibraryVersion({ libraryID, version: 0, lastSync: 0 }));
    }
    yield { ...progress };
  }
  yield* repeatUntilUnchanged(db, settingsOf(library));
  db.run(deletePass(library));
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
