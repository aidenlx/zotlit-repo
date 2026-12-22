/** Generated from the .sql files of this directory by `pnpm --filter @zotlit/db generate:queries`. */

import type { LibraryType } from "#lib/zt-library.ts";

import type { SqlValue, JsonText } from "@zotlit/sqlite";
import { query } from "@zotlit/sqlite";

export type AbsentParentsRow = { key: SqlValue | null };
export const absentParents = query<
  { keys: string; libraryID: number },
  AbsentParentsRow
>(
  "select j.value as key from json_each(?) as j\nwhere not exists (select 1 from items as p where p.libraryID = ? and p.key = j.value)",
  ["keys", "libraryID"],
);

export type AccountSettingsRow = { key: string; value: SqlValue | null };
export const accountSettings = query<void, AccountSettingsRow>(
  "select key, value from settings where setting = 'account' and key in ('userID', 'username')",
  [],
);

export type AccountUserIDRow = { userID: SqlValue | null };
export const accountUserID = query<void, AccountUserIDRow>(
  "select userID from replicaSyncAccount where account = 1\nunion all\nselect value from settings where setting = 'account' and key = 'userID'\nlimit 1",
  [],
);

export type ApplyReadTimesRow = { parentItemID: number | null };
export const applyReadTimes = query<{ itemIDs: string }, ApplyReadTimesRow>(
  "update itemAttachments set lastRead = setting.lastRead\nfrom (\n  select a.itemID, r.lastRead from json_each(?) as j\n  cross join itemAttachments as a on a.itemID = j.value\n  cross join items as i on i.itemID = a.itemID\n  cross join groups as g on g.libraryID = i.libraryID\n  left join replicaSyncReadTimes as r on r.key = 'lastRead_g' || g.groupID || '_' || i.key\n) as setting\nwhere itemAttachments.itemID = setting.itemID\n  and itemAttachments.lastRead is not setting.lastRead\nreturning parentItemID",
  ["itemIDs"],
);

export const beginPass = query<
  {
    type: string;
    id: number;
    sinceVersion: number;
    targetVersion: number;
    notesAccess: number;
  },
  never
>(
  "insert into replicaSyncLibraries (libraryType, remoteID, state, sinceVersion, targetVersion, targetNotesAccess)\nvalues (?, ?, 'downloading', ?, ?, ?)\non conflict (libraryType, remoteID) do update set state = 'downloading', sinceVersion = excluded.sinceVersion,\n  targetVersion = excluded.targetVersion, targetNotesAccess = excluded.targetNotesAccess",
  ["type", "id", "sinceVersion", "targetVersion", "notesAccess"],
);

export type ClearCollectionParentsRow = { key: string; version: number };
export const clearCollectionParents = query<
  { libraryID: number; keys: string },
  ClearCollectionParentsRow
>(
  "update collections set parentCollectionID = null\nwhere libraryID = ? and key in (select value from json_each(?))\nreturning key, version",
  ["libraryID", "keys"],
);

export const clearLibraryInbox = query<{ type: string; id: number }, never>(
  "delete from replicaInbox where libraryType = ? and remoteID = ?",
  ["type", "id"],
);

export type ClearReadTimesRow = { key: string };
export const clearReadTimes = query<{ rows: string }, ClearReadTimesRow>(
  "delete from replicaSyncReadTimes\nwhere key in (select value ->> 0 from json_each(?) where coalesce(value ->> 1, 0) = 0)\nreturning key",
  ["rows"],
);

export const clearStagedAccount = query<void, never>(
  "delete from replicaSyncAccount",
  [],
);

export const closeActivity = query<void, never>(
  "update itemIndexItems set activity = x.v\nfrom (select parentItemID as id, max(activity) as v from replicaBuildActivity group by parentItemID) as x\nwhere itemIndexItems.itemID = x.id\n  and (itemIndexItems.activity is null or x.v > itemIndexItems.activity)",
  [],
);

export const closeIndexedItems = query<{ after: number; high: number }, never>(
  "insert into itemIndexItems (itemID, libraryID, key, citationKey, modified, activity)\nselect s.itemID, s.libraryID, s.key, s.citationKey, s.modified, unixepoch(i.dateAdded) * 1000\nfrom replicaBuildSearch as s\njoin items as i on i.itemID = s.itemID\nwhere s.itemID > ? and s.itemID <= ?\norder by s.itemID",
  ["after", "high"],
);

export const closeItemTexts = query<{ after: number; high: number }, never>(
  "insert into itemIndex (rowid, title, shortTitle, creators, venue, year)\nselect itemID, title, shortTitle, creators, venue, year from replicaBuildSearch\nwhere itemID > ? and itemID <= ?\norder by itemID",
  ["after", "high"],
);

export const closeMembers = query<{ after: number; high: number }, never>(
  "insert into collectionItems (collectionID, itemID, orderIndex)\nselect collectionID, itemID, (select coalesce(max(orderIndex) + 1, 0) from collectionItems as x\n    where x.collectionID = m.collectionID) + row_number() over (partition by collectionID order by seq) - 1\nfrom replicaBuildMembers as m\nwhere seq > ? and seq <= ?",
  ["after", "high"],
);

export type CollectionsToRemoveRow = { id: number; key: string };
export const collectionsToRemove = query<
  { libraryID: number; keys: string },
  CollectionsToRemoveRow
>(
  "with recursive doomed(collectionID) as (\n  select collectionID from collections where libraryID = ? and key in (select value from json_each(?))\n  union select child.collectionID from collections as child join doomed on child.parentCollectionID = doomed.collectionID\n)\nselect d.collectionID as id, c.key from doomed as d join collections as c using (collectionID)",
  ["libraryID", "keys"],
);

export const completePass = query<{ type: string; id: number }, never>(
  "update replicaSyncLibraries set state = 'complete' where libraryType = ? and remoteID = ?",
  ["type", "id"],
);

export type CompletePassesRow = {
  libraryType: LibraryType;
  remoteID: number;
  targetVersion: number | null;
  targetNotesAccess: number | null;
};
export const completePasses = query<void, CompletePassesRow>(
  "select libraryType, remoteID, targetVersion, targetNotesAccess\nfrom replicaSyncLibraries where state = 'complete'",
  [],
);

export type CreateGroupLibraryRow = { libraryID: number };
export const createGroupLibrary = query<void, CreateGroupLibraryRow>(
  "insert into libraries (type, editable, filesEditable) values ('group', 0, 0) returning libraryID",
  [],
);

export const createUserLibrary = query<{ libraryID: number }, never>(
  "insert into libraries (libraryID, type, editable, filesEditable) values (?, 'user', 0, 0)",
  ["libraryID"],
);

export const deleteCollections = query<{ collectionIDs: string }, never>(
  "delete from collections where collectionID in (select value from json_each(?))",
  ["collectionIDs"],
);

export const deleteCreators = query<{ itemIDs: string }, never>(
  "delete from creators\nwhere creatorID in (select creatorID from itemCreators where itemID in (select value from json_each(?)))",
  ["itemIDs"],
);

export const deleteGroup = query<{ groupID: number }, never>(
  "delete from groups where groupID = ?",
  ["groupID"],
);

export const deleteInbox = query<{ seq: number }, never>(
  "delete from replicaInbox where seq = ?",
  ["seq"],
);

export type DeleteItemTagsRow = { tagID: number };
export const deleteItemTags = query<{ itemIDs: string }, DeleteItemTagsRow>(
  "delete from itemTags where itemID in (select value from json_each(?)) returning tagID",
  ["itemIDs"],
);

export const deleteItemTexts = query<{ itemIDs: string }, never>(
  "delete from itemIndex where rowid in (select value from json_each(?))",
  ["itemIDs"],
);

export const deleteLibrary = query<{ libraryID: number }, never>(
  "delete from libraries where libraryID = ?",
  ["libraryID"],
);

export const deleteMembersOf = query<{ collectionIDs: string }, never>(
  "delete from collectionItems where collectionID in (select value from json_each(?))",
  ["collectionIDs"],
);

export const deleteOtherMembers = query<
  { itemIDs: string; keptMembers: string; libraryID: number },
  never
>(
  "delete from collectionItems\nwhere itemID in (select value from json_each(?)) and (collectionID, itemID) not in (\n  select c.collectionID, j.value ->> 0 from json_each(?) as j\n  cross join collections as c on c.libraryID = ? and c.key = j.value ->> 1)",
  ["itemIDs", "keptMembers", "libraryID"],
);

export const deletePass = query<{ type: string; id: number }, never>(
  "delete from replicaSyncLibraries where libraryType = ? and remoteID = ?",
  ["type", "id"],
);

export const deletePendingSlice = query<
  { libraryID: number; limit: number },
  never
>(
  "delete from replicaPending where libraryID = ? and (objectType, key) in (\n  select objectType, key from replicaPending where libraryID = ? limit ?)",
  ["libraryID", "libraryID", "limit"],
);

export const deletePendingUnder = query<
  { libraryID: number; keys: string; limit: number },
  never
>(
  "delete from replicaPending\nwhere libraryID = ? and objectType = 'collection' and key in (\n  select key from replicaPending where libraryID = ? and objectType = 'collection'\n    and (key in (select value from json_each(?)) or parentKey in (select value from json_each(?)))\n  limit ?)",
  ["libraryID", "libraryID", "keys", "keys", "limit"],
);

export const deleteSettings = query<
  { type: string; id: number; limit: number },
  never
>(
  "delete from replicaSyncSettings where libraryType = ? and remoteID = ? and key in (\n  select key from replicaSyncSettings where libraryType = ? and remoteID = ? limit ?)",
  ["type", "id", "type", "id", "limit"],
);

export const deleteSkippedSlice = query<
  { libraryID: number; limit: number },
  never
>(
  "delete from replicaSkipped where libraryID = ? and key in (\n  select key from replicaSkipped where libraryID = ? limit ?)",
  ["libraryID", "libraryID", "limit"],
);

export const deleteStagedMembersOf = query<{ collectionIDs: string }, never>(
  "delete from replicaBuildMembers where collectionID in (select value from json_each(?))",
  ["collectionIDs"],
);

export const deleteSyncMeta = query<{ key: string }, never>(
  "delete from replicaSyncMeta where key = ?",
  ["key"],
);

export const deleteUnlistedPasses = query<{ listed: string }, never>(
  "delete from replicaSyncLibraries where (libraryType, remoteID) in (\n  select libraryType, remoteID from replicaSyncLibraries as l\n  where libraryType = 'group' and not exists (\n    select 1 from json_each(?) as j where j.value ->> 0 = l.libraryType and j.value ->> 1 = l.remoteID)\n    and not exists (select 1 from groups as g where g.groupID = l.remoteID))",
  ["listed"],
);

export const deleteUnlistedSettings = query<{ listed: string }, never>(
  "delete from replicaSyncSettings where (libraryType, remoteID) in (\n  select libraryType, remoteID from replicaSyncLibraries as l\n  where libraryType = 'group' and not exists (\n    select 1 from json_each(?) as j where j.value ->> 0 = l.libraryType and j.value ->> 1 = l.remoteID)\n    and not exists (select 1 from groups as g where g.groupID = l.remoteID))",
  ["listed"],
);

export const deleteUnusedTags = query<{ tagIDs: string }, never>(
  "delete from tags\nwhere tagID in (select value from json_each(?))\n  and not exists (select 1 from itemTags as t where t.tagID = tags.tagID)",
  ["tagIDs"],
);

export const deleteValues = query<{ itemIDs: string }, never>(
  "delete from itemDataValues\nwhere valueID in (select valueID from itemData where itemID in (select value from json_each(?)))",
  ["itemIDs"],
);

export const endPass = query<
  {
    type: string;
    id: number;
    version: number;
    notesAccess: number | null;
    lastSync: number;
  },
  never
>(
  "insert into replicaSyncLibraries (libraryType, remoteID, state, sinceVersion, notesAccess, lastSync)\nvalues (?, ?, 'idle', ?, ?, ?)\non conflict (libraryType, remoteID) do update set state = 'idle', sinceVersion = excluded.sinceVersion,\n  targetVersion = null, notesAccess = coalesce(excluded.notesAccess, notesAccess), targetNotesAccess = null,\n  lastSync = excluded.lastSync",
  ["type", "id", "version", "notesAccess", "lastSync"],
);

export type FirstInboxRow = { seq: number; list: string; json: string };
export const firstInbox = query<{ type: string; id: number }, FirstInboxRow>(
  "select seq, list, json from replicaInbox where libraryType = ? and remoteID = ? order by seq limit 1",
  ["type", "id"],
);

export type ForgetPendingRow = { key: string };
export const forgetPending = query<
  { libraryID: number; objectType: string; keys: string },
  ForgetPendingRow
>(
  "delete from replicaPending\nwhere libraryID = ? and objectType = ? and key in (select value from json_each(?))\nreturning key",
  ["libraryID", "objectType", "keys"],
);

export const forgetSkipped = query<{ libraryID: number; keys: string }, never>(
  "delete from replicaSkipped where libraryID = ? and key in (select value from json_each(?))",
  ["libraryID", "keys"],
);

export type GroupAttachmentsRow = { itemID: number };
export const groupAttachments = query<{ keys: string }, GroupAttachmentsRow>(
  "select i.itemID from json_each(?) as j\ncross join groups as g on g.groupID = j.value ->> 0\ncross join items as i on i.libraryID = g.libraryID and i.key = j.value ->> 1",
  ["keys"],
);

export type GroupLibraryRow = { libraryID: number };
export const groupLibrary = query<{ groupID: number }, GroupLibraryRow>(
  "select libraryID from groups where groupID = ?",
  ["groupID"],
);

export type GroupTextsRow = { name: string; description: string };
export const groupTexts = query<{ groupID: number }, GroupTextsRow>(
  "select name, description from groups where groupID = ?",
  ["groupID"],
);

export type GroupVersionsRow = { groupID: number; version: number };
export const groupVersions = query<void, GroupVersionsRow>(
  "select groupID, version from groups",
  [],
);

export const idleUnlistedPasses = query<{ listed: string }, never>(
  "update replicaSyncLibraries set state = 'idle', targetVersion = null, targetNotesAccess = null\nwhere state != 'idle' and not exists (\n    select 1 from json_each(?) as j where j.value ->> 0 = libraryType and j.value ->> 1 = remoteID)",
  ["listed"],
);

export type ItemCountRow = { count: number };
export const itemCount = query<void, ItemCountRow>(
  "select count(*) as count from items",
  [],
);

export type ItemOfKeyRow = { itemID: number };
export const itemOfKey = query<
  { libraryID: number; key: string },
  ItemOfKeyRow
>("select itemID from items where libraryID = ? and key = ?", [
  "libraryID",
  "key",
]);

export type ItemsToRemoveRow = { id: number; key: string };
export const itemsToRemove = query<
  { libraryID: number; keys: string },
  ItemsToRemoveRow
>(
  "with recursive doomed(itemID) as (\n  select itemID from items where libraryID = ? and key in (select value from json_each(?))\n  union select child.itemID from itemAttachments as child join doomed on child.parentItemID = doomed.itemID\n  union select child.itemID from itemNotes as child join doomed on child.parentItemID = doomed.itemID\n  union select child.itemID from itemAnnotations as child join doomed on child.parentItemID = doomed.itemID\n)\nselect d.itemID as id, i.key from doomed as d join items as i using (itemID)",
  ["libraryID", "keys"],
);

export const joinReleasedCollections = query<
  { libraryID: number; rows: string },
  never
>(
  "update collections set parentCollectionID = (\n  select p.collectionID from collections as p where p.libraryID = ? and p.key = j.value ->> 1)\nfrom json_each(?) as j\nwhere collections.collectionID = (\n  select c.collectionID from collections as c where c.libraryID = ? and c.key = j.value ->> 0)",
  ["libraryID", "rows", "libraryID"],
);

export type KeyOfItemRow = { libraryID: number; key: string };
export const keyOfItem = query<{ itemID: number }, KeyOfItemRow>(
  "select libraryID, key from items where itemID = ?",
  ["itemID"],
);

export type LibraryKeysRow = { present: SqlValue };
export const libraryKeys = query<{ libraryID: number }, LibraryKeysRow>(
  "select 1 as present from items where libraryID = ?\nunion all\nselect 1 from collections where libraryID = ?\nunion all\nselect 1 from replicaPending where libraryID = ?\nunion all\nselect 1 from replicaSkipped where libraryID = ?\nlimit 1",
  ["libraryID", "libraryID", "libraryID", "libraryID"],
);

export type LibraryVersionRow = { version: number };
export const libraryVersion = query<{ libraryID: number }, LibraryVersionRow>(
  "select version from libraries where libraryID = ?",
  ["libraryID"],
);

export type NextMemberRangeRow = { high: number | null };
export const nextMemberRange = query<
  { after: number; limit: number },
  NextMemberRangeRow
>(
  "select max(seq) as high from (\n  select seq from replicaBuildMembers where seq > ? order by seq limit ?)",
  ["after", "limit"],
);

export type NextSearchRangeRow = { high: number | null };
export const nextSearchRange = query<
  { after: number; limit: number },
  NextSearchRangeRow
>(
  "select max(itemID) as high from (\n  select itemID from replicaBuildSearch where itemID > ? order by itemID limit ?)",
  ["after", "limit"],
);

export type ParentsOfItemsRow = { id: number };
export const parentsOfItems = query<{ itemIDs: string }, ParentsOfItemsRow>(
  "select n.parentItemID as id from itemNotes as n\nwhere n.itemID in (select value from json_each(?)) and n.parentItemID is not null\nunion\nselect a.parentItemID from itemAttachments as a\nwhere a.itemID in (select value from json_each(?)) and a.parentItemID is not null\nunion\nselect a.parentItemID from itemAnnotations as n\njoin itemAttachments as a on a.itemID = n.parentItemID\nwhere n.itemID in (select value from json_each(?)) and a.parentItemID is not null",
  ["itemIDs", "itemIDs", "itemIDs"],
);

export type ReadTimeKeysRow = { key: string };
export const readTimeKeys = query<void, ReadTimeKeysRow>(
  "select key from replicaSyncReadTimes order by key",
  [],
);

export const recordSync = query<
  { type: string; id: number; lastSync: number },
  never
>(
  "insert into replicaSyncLibraries (libraryType, remoteID, state, sinceVersion, lastSync)\nvalues (?, ?, 'idle', 0, ?)\non conflict (libraryType, remoteID) do update set lastSync = excluded.lastSync",
  ["type", "id", "lastSync"],
);

export type ReleaseCollectionsRow = { key: string; parentKey: string };
export const releaseCollections = query<
  { libraryID: number; parents: string; limit: number },
  ReleaseCollectionsRow
>(
  "delete from replicaPending\nwhere libraryID = ? and objectType = 'collection' and key in (\n  select key from replicaPending\n  where libraryID = ? and objectType = 'collection' and parentKey in (select value from json_each(?))\n  limit ?)\nreturning key, parentKey",
  ["libraryID", "libraryID", "parents", "limit"],
);

export type ReleaseItemsRow = { json: string | null };
export const releaseItems = query<
  { libraryID: number; parents: string; limit: number },
  ReleaseItemsRow
>(
  "delete from replicaPending\nwhere libraryID = ? and objectType = 'item' and key in (\n  select key from replicaPending\n  where libraryID = ? and objectType = 'item' and parentKey in (select value from json_each(?))\n  limit ?)\nreturning json",
  ["libraryID", "libraryID", "parents", "limit"],
);

export const reopenPasses = query<void, never>(
  "update replicaSyncLibraries set state = 'downloading' where state = 'complete'",
  [],
);

export type ReplicaCommitRow = {
  libraries: JsonText<
    {
      libraryType: LibraryType;
      remoteID: number;
      state: string;
      sinceVersion: number;
      targetVersion: number | null;
      lastSync: number | null;
      committedVersion: number | null;
      deferred: number;
      skipped: number;
    }[]
  >;
  zoteroLocale: string | null;
  account: JsonText<{ key: string; value: unknown }[]>;
};
export const replicaCommit = query<{ userLibraryID: number }, ReplicaCommitRow>(
  "select\n  (select json_group_array(json_object(\n      'libraryType', s.libraryType,\n      'remoteID', s.remoteID,\n      'state', s.state,\n      'sinceVersion', s.sinceVersion,\n      'targetVersion', s.targetVersion,\n      'lastSync', s.lastSync,\n      'committedVersion', (select l.version from libraries as l where l.libraryID = s.libraryID),\n      'deferred', (select count(*) from replicaPending as o where o.libraryID = s.libraryID),\n      'skipped', (select count(*) from replicaSkipped as o where o.libraryID = s.libraryID)))\n    from (\n      select r.*, case r.libraryType when 'user' then ?\n        else (select g.libraryID from groups as g where g.groupID = r.remoteID) end as libraryID\n      from replicaSyncLibraries as r) as s) as libraries,\n  (select value from replicaSyncMeta where key = 'zoteroLocale') as zoteroLocale,\n  (select json_group_array(json_object('key', key, 'value', value)) from settings\n    where setting = 'account' and key in ('userID', 'localUserKey', 'username')) as account",
  ["userLibraryID"],
);

export const restoreCollections = query<{ collectionIDs: string }, never>(
  "delete from deletedCollections where collectionID in (select value from json_each(?))",
  ["collectionIDs"],
);

export type RetainedItemRow = { present: SqlValue };
export const retainedItem = query<
  { libraryID: number; keys: string },
  RetainedItemRow
>(
  "select 1 as present from replicaPending\nwhere libraryID = ? and objectType = 'item' and key in (select value from json_each(?))\nunion all\nselect 1 from replicaSkipped where libraryID = ? and key in (select value from json_each(?))\nlimit 1",
  ["libraryID", "keys", "libraryID", "keys"],
);

export type SomeCollectionKeysRow = { key: string };
export const someCollectionKeys = query<
  { libraryID: number; limit: number },
  SomeCollectionKeysRow
>("select key from collections where libraryID = ? limit ?", [
  "libraryID",
  "limit",
]);

export type SomeItemKeysRow = { key: string };
export const someItemKeys = query<
  { libraryID: number; limit: number },
  SomeItemKeysRow
>("select key from items where libraryID = ? limit ?", ["libraryID", "limit"]);

export const stageAnnotations = query<void, never>(
  "insert into replicaBuildHolders\nselect r.att, unixepoch(n.dateModified) * 1000\nfrom (select itemID, parentItemID as att from itemAnnotations indexed by itemAnnotations_parentItemID\n  order by itemID limit -1) as r\ncross join items as n on n.itemID = r.itemID\nwhere unixepoch(n.dateModified) is not null and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)",
  [],
);

export const stageHolders = query<void, never>(
  "insert into replicaBuildActivity\nselect a.parentItemID, y.v\nfrom (select attachmentID as att, max(activity) as v from replicaBuildHolders group by attachmentID) as y\ncross join itemAttachments as a on a.itemID = y.att\nwhere a.parentItemID is not null and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)",
  [],
);

export const stageMembers = query<{ rows: string; libraryID: number }, never>(
  "insert into replicaBuildMembers (itemID, collectionID)\nselect j.value ->> 0, c.collectionID from json_each(?) as j\ncross join collections as c on c.libraryID = ? and c.key = j.value ->> 1",
  ["rows", "libraryID"],
);

export const stageNotes = query<void, never>(
  "insert into replicaBuildActivity\nselect r.parent, unixepoch(n.dateModified) * 1000\nfrom (select itemID, parentItemID as parent from itemNotes indexed by itemNotes_parentItemID\n  where parentItemID is not null order by itemID limit -1) as r\ncross join items as n on n.itemID = r.itemID\nwhere unixepoch(n.dateModified) is not null and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)",
  [],
);

export const stageReads = query<void, never>(
  "insert into replicaBuildActivity\nselect a.parentItemID, a.lastRead * 1000 from itemAttachments as a not indexed\nwhere a.parentItemID is not null and a.lastRead is not null and a.linkMode in (0, 1, 2, 3)\n  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)",
  [],
);

export const stageSyncAccount = query<
  { userID: number; username: string },
  never
>(
  "insert into replicaSyncAccount (account, userID, username) values (1, ?, ?)\non conflict (account) do update set userID = excluded.userID, username = excluded.username",
  ["userID", "username"],
);

export const stageSyncSettings = query<
  { type: string; id: number; rows: string },
  never
>(
  "insert into replicaSyncSettings (libraryType, remoteID, key, value)\nselect ?, ?, value ->> 0, value ->> 1 from json_each(?) where true\non conflict (libraryType, remoteID, key) do update set value = excluded.value",
  ["type", "id", "rows"],
);

export type StagedAccountRow = { userID: number; username: string };
export const stagedAccount = query<void, StagedAccountRow>(
  "select userID, username from replicaSyncAccount where account = 1",
  [],
);

export type SyncMetaValueRow = { value: string };
export const syncMetaValue = query<{ key: string }, SyncMetaValueRow>(
  "select value from replicaSyncMeta where key = ?",
  ["key"],
);

export type SyncNotesAccessRow = { notesAccess: number | null };
export const syncNotesAccess = query<
  { type: string; id: number },
  SyncNotesAccessRow
>(
  "select notesAccess from replicaSyncLibraries where libraryType = ? and remoteID = ?",
  ["type", "id"],
);

export type TakeReadTimesRow = { key: string };
export const takeReadTimes = query<{ limit: number }, TakeReadTimesRow>(
  "delete from replicaSyncReadTimes\nwhere key in (select key from replicaSyncReadTimes limit ?)\nreturning key",
  ["limit"],
);

export type TakeSettingsRow = { key: string; value: number | null };
export const takeSettings = query<
  { type: string; id: number; limit: number },
  TakeSettingsRow
>(
  "delete from replicaSyncSettings where libraryType = ? and remoteID = ? and key in (\n  select key from replicaSyncSettings where libraryType = ? and remoteID = ? order by key limit ?)\nreturning key, value",
  ["type", "id", "type", "id", "limit"],
);

export const trashCollections = query<
  { writtenAt: string; collectionIDs: string },
  never
>(
  "insert or replace into deletedCollections (collectionID, dateDeleted)\nselect value, cast(? as text) from json_each(?)",
  ["writtenAt", "collectionIDs"],
);

export const trashItems = query<{ writtenAt: string; itemIDs: string }, never>(
  "insert into deletedItems (itemID, dateDeleted) select value, cast(? as text) from json_each(?)",
  ["writtenAt", "itemIDs"],
);

export type UnpublishableLibrariesRow = {
  libraryType: LibraryType;
  remoteID: number;
};
export const unpublishableLibraries = query<
  { listed: string },
  UnpublishableLibrariesRow
>(
  "select libraryType, remoteID from replicaSyncLibraries as l\nwhere state <> 'complete' or not exists (\n    select 1 from json_each(?) as j where j.value ->> 0 = l.libraryType and j.value ->> 1 = l.remoteID)\nunion\nselect 'group', g.groupID from groups as g\nwhere not exists (\n    select 1 from json_each(?) as j where j.value ->> 0 = 'group' and j.value ->> 1 = g.groupID)\n  or not exists (\n    select 1 from replicaSyncLibraries as l\n    where l.libraryType = 'group' and l.remoteID = g.groupID and l.state = 'complete')",
  ["listed", "listed"],
);

export type VocabularyNamesRow = {
  kind: SqlValue;
  name: string | null;
  id: number;
};
export const vocabularyNames = query<void, VocabularyNamesRow>(
  "select 'itemType' as kind, typeName as name, itemTypeID as id from itemTypesCombined where custom = 0\nunion all\nselect 'field', fieldName, fieldID from fieldsCombined where custom = 0\nunion all\nselect 'creatorType', creatorType, creatorTypeID from creatorTypes",
  [],
);

export const writeAccount = query<{ userID: number; username: string }, never>(
  "insert into settings (setting, key, value)\nvalues ('account', 'userID', cast(? as integer)), ('account', 'username', cast(? as text))\non conflict (setting, key) do update set value = excluded.value",
  ["userID", "username"],
);

export const writeAnnotations = query<
  { libraryID: number; rows: string },
  never
>(
  "insert into itemAnnotations (itemID, parentItemID, type, authorName, text, comment, color, pageLabel, sortIndex, position, isExternal)\nselect j.value ->> 0, (select p.itemID from items as p where p.libraryID = ? and p.key = j.value ->> 1),\n  j.value ->> 2, j.value ->> 3, j.value ->> 4, j.value ->> 5, j.value ->> 6, j.value ->> 7, j.value ->> 8, j.value ->> 9, 0\nfrom json_each(?) as j",
  ["libraryID", "rows"],
);

export const writeAttachments = query<
  { libraryID: number; rows: string },
  never
>(
  "insert into itemAttachments (itemID, parentItemID, linkMode, contentType, charsetID, path, syncState, lastRead, storageModTime, storageHash)\nselect j.value ->> 0, (select p.itemID from items as p where p.libraryID = ? and p.key = j.value ->> 1),\n  j.value ->> 2, j.value ->> 3, (select charsetID from charsets where charset = j.value ->> 4), j.value ->> 5, 0,\n  j.value ->> 6, j.value ->> 7, j.value ->> 8\nfrom json_each(?) as j",
  ["libraryID", "rows"],
);

export const writeBaseFields = query<
  { itemTypeID: number; rows: string },
  never
>(
  "insert into baseFieldMappingsCombined (itemTypeID, baseFieldID, fieldID)\nselect ?, value ->> 0, value ->> 1 from json_each(?)",
  ["itemTypeID", "rows"],
);

export const writeCharsets = query<{ rows: string }, never>(
  "insert into charsets (charsetID, charset)\nselect value ->> 0, value ->> 1 from json_each(?)",
  ["rows"],
);

export const writeCollectionParents = query<
  { libraryID: number; rows: string },
  never
>(
  "update collections set parentCollectionID = (\n  select p.collectionID from collections as p where p.libraryID = ? and p.key = j.value ->> 1)\nfrom json_each(?) as j\nwhere collections.collectionID = j.value ->> 0",
  ["libraryID", "rows"],
);

export type WriteCollectionsRow = { key: string; id: number };
export const writeCollections = query<
  { writtenAt: number | string | Uint8Array; libraryID: number; rows: string },
  WriteCollectionsRow
>(
  "insert into collections (collectionName, parentCollectionID, clientDateModified, libraryID, key, version, synced)\nselect value ->> 1, null, ?, ?, value ->> 0, value ->> 2, 1\nfrom json_each(?) where true\non conflict (libraryID, key) do update set collectionName = excluded.collectionName,\n  version = excluded.version, synced = 1\nreturning key, collectionID as id",
  ["writtenAt", "libraryID", "rows"],
);

export const writeCombinedItemType = query<
  { itemTypeID: number; name: string },
  never
>(
  "insert into itemTypesCombined (itemTypeID, typeName, display, custom) values (?, ?, 1, 0)",
  ["itemTypeID", "name"],
);

export const writeCreatorTypes = query<{ rows: string }, never>(
  "insert into creatorTypes (creatorTypeID, creatorType)\nselect value ->> 1, value ->> 0 from json_each(?)",
  ["rows"],
);

export const writeCreators = query<{ rows: string }, never>(
  "insert into creators (creatorID, firstName, lastName, fieldMode)\nselect value ->> 6, value ->> 1, value ->> 2, value ->> 3 from json_each(?)",
  ["rows"],
);

export const writeFields = query<{ rows: string }, never>(
  "insert into fieldsCombined (fieldID, fieldName, label, fieldFormatID, custom)\nselect value ->> 1, value ->> 0, null, null, 0 from json_each(?)",
  ["rows"],
);

export const writeFileSizes = query<{ rows: string }, never>(
  "insert into replicaFileSizes (itemID, size)\nselect j.value ->> 0, j.value ->> 9 from json_each(?) as j where j.value ->> 9 is not null",
  ["rows"],
);

export const writeGroup = query<
  {
    groupID: number;
    libraryID: number;
    name: string;
    description: string;
    version: number;
  },
  never
>(
  "insert into groups (groupID, libraryID, name, description, version)\nvalues (?, ?, ?, ?, ?)\non conflict (groupID) do update set name = excluded.name, description = excluded.description, version = excluded.version",
  ["groupID", "libraryID", "name", "description", "version"],
);

export const writeGroupItems = query<{ rows: string }, never>(
  "insert into groupItems (itemID, createdByUserID, lastModifiedByUserID)\nselect value ->> 0, value ->> 1, value ->> 2 from json_each(?)",
  ["rows"],
);

export const writeInbox = query<
  { type: string; id: number; list: string; json: string },
  never
>(
  "insert into replicaInbox (libraryType, remoteID, list, json) values (?, ?, ?, ?)",
  ["type", "id", "list", "json"],
);

export const writeItemCreators = query<{ rows: string }, never>(
  "insert into itemCreators (itemID, creatorID, creatorTypeID, orderIndex)\nselect value ->> 0, value ->> 6, value ->> 4, value ->> 5 from json_each(?)",
  ["rows"],
);

export const writeItemData = query<{ rows: string }, never>(
  "insert into itemData (itemID, fieldID, valueID)\nselect value ->> 0, value ->> 1, value ->> 3 from json_each(?)",
  ["rows"],
);

export const writeItemTags = query<{ rows: string }, never>(
  "insert into itemTags (itemID, tagID, type)\nselect j.value ->> 0, t.tagID, j.value ->> 2 from json_each(?) as j\njoin tags as t on t.name = j.value ->> 1",
  ["rows"],
);

export const writeItemType = query<{ itemTypeID: number; name: string }, never>(
  "insert into itemTypes (itemTypeID, typeName, templateItemTypeID, display) values (?, ?, null, 1)",
  ["itemTypeID", "name"],
);

export const writeItemTypeCreators = query<
  { itemTypeID: number; rows: string },
  never
>(
  "insert into itemTypeCreatorTypes (itemTypeID, creatorTypeID, primaryField)\nselect ?, value ->> 0, value ->> 1 from json_each(?)",
  ["itemTypeID", "rows"],
);

export type WriteItemsRow = { key: string; id: number };
export const writeItems = query<
  { libraryID: number; rows: string },
  WriteItemsRow
>(
  "insert into items (itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key, version, synced)\nselect value ->> 1, value ->> 2, value ->> 3, value ->> 3, ?, value ->> 0, value ->> 4, 1\nfrom json_each(?) where true\non conflict (libraryID, key) do update set itemTypeID = excluded.itemTypeID, dateAdded = excluded.dateAdded,\n  dateModified = excluded.dateModified, clientDateModified = excluded.clientDateModified,\n  version = excluded.version, synced = 1\nreturning key, itemID as id",
  ["libraryID", "rows"],
);

export const writeLibraryVersion = query<
  { version: number; lastSync: number; libraryID: number },
  never
>("update libraries set version = ?, lastSync = ? where libraryID = ?", [
  "version",
  "lastSync",
  "libraryID",
]);

export const writeLocalUserKey = query<{ key: string }, never>(
  "insert into settings (setting, key, value) values ('account', 'localUserKey', cast(? as text))",
  ["key"],
);

export type WriteLoopedCollectionsRow = { key: string };
export const writeLoopedCollections = query<
  { libraryID: number },
  WriteLoopedCollectionsRow
>(
  "with recursive walk(start, node) as (\n  select collectionID, parentCollectionID from collections\n  where libraryID = ? and parentCollectionID is not null\n  union\n  select w.start, p.parentCollectionID from walk as w\n  join collections as p on p.collectionID = w.node\n  where p.parentCollectionID is not null)\ninsert or replace into replicaPending (libraryID, objectType, key, parentKey, json)\nselect ?, 'collection', c.key, p.key, null\nfrom collections as c\njoin collections as p on p.collectionID = c.parentCollectionID\nwhere c.collectionID in (select start from walk where node = start)\n  and not exists (\n    select 1 from walk as w join collections as o on o.collectionID = w.node\n    where w.start = c.collectionID and w.node != c.collectionID\n      and (o.version > c.version or (o.version = c.version and o.key > c.key)))\nreturning key",
  ["libraryID", "libraryID"],
);

export const writeMembers = query<{ rows: string; libraryID: number }, never>(
  "insert into collectionItems (collectionID, itemID, orderIndex)\nwith m as materialized (\n  select c.collectionID as collectionID, j.value ->> 0 as itemID, j.key as position\n  from json_each(?) as j\n  cross join collections as c on c.libraryID = ? and c.key = j.value ->> 1\n  where not exists (select 1 from collectionItems as x\n    where x.collectionID = c.collectionID and x.itemID = j.value ->> 0)),\nbase as materialized (\n  select collectionID, (select coalesce(max(orderIndex) + 1, 0) from collectionItems as x\n    where x.collectionID = m.collectionID) as start from m group by collectionID)\nselect m.collectionID, m.itemID, base.start + row_number() over (partition by m.collectionID order by m.position) - 1\nfrom m join base using (collectionID)",
  ["rows", "libraryID"],
);

export const writeNotes = query<{ libraryID: number; rows: string }, never>(
  "insert into itemNotes (itemID, parentItemID, note, title)\nselect j.value ->> 0, (select p.itemID from items as p where p.libraryID = ? and p.key = j.value ->> 1),\n  j.value ->> 2, j.value ->> 3\nfrom json_each(?) as j",
  ["libraryID", "rows"],
);

export type WritePendingCollectionsRow = { key: string; parentKey: string };
export const writePendingCollections = query<
  { libraryID: number; rows: string },
  WritePendingCollectionsRow
>(
  "insert into replicaPending (libraryID, objectType, key, parentKey, json)\nselect ?, 'collection', j.value ->> 0, j.value ->> 3, null\nfrom json_each(?) as j\nwhere j.value ->> 3 is not null and not exists (\n  select 1 from collections as p where p.libraryID = ? and p.key = j.value ->> 3)\nreturning key, parentKey",
  ["libraryID", "rows", "libraryID"],
);

export const writePendingItems = query<
  { libraryID: number; rows: string },
  never
>(
  "insert into replicaPending (libraryID, objectType, key, parentKey, json)\nselect ?, 'item', value ->> 0, value ->> 1, value ->> 2 from json_each(?)",
  ["libraryID", "rows"],
);

export const writePredicates = query<{ rows: string }, never>(
  "insert or ignore into relationPredicates (predicate) select value ->> 1 from json_each(?)",
  ["rows"],
);

export type WriteReadTimesRow = { key: string };
export const writeReadTimes = query<{ rows: string }, WriteReadTimesRow>(
  "insert into replicaSyncReadTimes (key, lastRead)\nselect value ->> 0, value ->> 1 from json_each(?) where coalesce(value ->> 1, 0) != 0\non conflict (key) do update set lastRead = excluded.lastRead where lastRead is not excluded.lastRead\nreturning key",
  ["rows"],
);

export const writeRelations = query<{ rows: string }, never>(
  "insert into itemRelations (itemID, predicateID, object)\nselect j.value ->> 0, p.predicateID, j.value ->> 2 from json_each(?) as j\njoin relationPredicates as p on p.predicate = j.value ->> 1",
  ["rows"],
);

export const writeSchemaVersions = query<{ versions: string }, never>(
  "insert into version (schema, version) select key, value from json_each(?)",
  ["versions"],
);

export const writeSkipped = query<
  { libraryID: number; vocabularyVersion: number; rows: string },
  never
>(
  "insert or replace into replicaSkipped (libraryID, key, version, vocabularyVersion, reason)\nselect ?, value ->> 0, value ->> 1, ?, value ->> 2 from json_each(?)",
  ["libraryID", "vocabularyVersion", "rows"],
);

export const writeSyncMeta = query<{ key: string; value: string }, never>(
  "insert or replace into replicaSyncMeta (key, value) values (?, ?)",
  ["key", "value"],
);

export const writeTags = query<{ rows: string }, never>(
  "insert or ignore into tags (name) select value ->> 1 from json_each(?)",
  ["rows"],
);

export const writeUsers = query<{ rows: string }, never>(
  "insert into users (userID, name) select value ->> 0, value ->> 1 from json_each(?) where true\non conflict (userID) do update set name = excluded.name",
  ["rows"],
);

export const writeValues = query<{ rows: string }, never>(
  "insert into itemDataValues (valueID, value)\nselect value ->> 3, value ->> 2 from json_each(?)",
  ["rows"],
);

export type WriterFactsRow = {
  foreignKeys: SqlValue | null;
  lastItemID: number;
  lastCollectionID: number;
  nextValueID: number;
  nextCreatorID: number;
  pendingItems: number;
  pendingCollections: number;
  skipped: number;
  search: SqlValue;
  staged: SqlValue;
  units: SqlValue;
  vocabulary: number | null;
};
export const writerFacts = query<void, WriterFactsRow>(
  "select\n  (select foreign_keys from pragma_foreign_keys) as foreignKeys,\n  (select coalesce(max(itemID), 0) from items) as lastItemID,\n  (select coalesce(max(collectionID), 0) from collections) as lastCollectionID,\n  (select coalesce(max(valueID), 0) + 1 from itemDataValues) as nextValueID,\n  (select coalesce(max(creatorID), 0) + 1 from creators) as nextCreatorID,\n  (select count(*) from replicaPending where objectType = 'item') as pendingItems,\n  (select count(*) from replicaPending where objectType = 'collection') as pendingCollections,\n  (select count(*) from replicaSkipped) as skipped,\n  exists (select 1 from sqlite_schema where name = 'itemIndex') as search,\n  exists (select 1 from sqlite_schema where name = 'replicaBuildSearch') as staged,\n  exists (select 1 from sqlite_schema where name = 'unitIndexMeta') as units,\n  (select version from version where schema = 'globalSchema') as vocabulary",
  [],
);
