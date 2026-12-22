/** Generated from the .sql files of this directory by `pnpm --filter @zotlit/db generate:queries`. */

import type { SqlValue } from "@zotlit/sqlite";
import { query } from "@zotlit/sqlite";

export type AnyIndexedItemRow = { present: SqlValue };
export const anyIndexedItem = query<void, AnyIndexedItemRow>(
  "select 1 as present from itemIndexItems limit 1",
  [],
);

export type ChangedBehindMarkRow = { changed: SqlValue };
export const changedBehindMark = query<void, ChangedBehindMarkRow>(
  "select 1 as changed\nfrom itemIndexItems as k\ncross join items as i on i.itemID = k.itemID\nwhere k.modified is not i.dateModified\nunion all\nselect 1 from items as i\nwhere +i.libraryID in (select libraryID from libraries where type in ('user', 'group'))\n  and i.itemTypeID not in (select itemTypeID from itemTypesCombined where typeName in ('attachment', 'note', 'annotation'))\n  and i.itemID not in (select itemID from deletedItems)\n  and i.itemID not in (select itemID from itemIndexItems)\n  and i.itemID not in (select itemID from itemIndexPending)\nlimit 1",
  [],
);

export const clearSourceUnfinished = query<void, never>(
  "delete from itemIndexSource where key = 'unfinished'",
  [],
);

export type CountMetaTablesRow = { count: number };
export const countMetaTables = query<void, CountMetaTablesRow>(
  "select count(*) as count from sqlite_master\nwhere type = 'table' and name in ('unitIndexMeta', 'itemIndexMeta')",
  [],
);

export const endItemQueue = query<void, never>(
  "delete from itemIndexMeta where key in ('queued', 'total')",
  [],
);

export const endUnitBuild = query<void, never>(
  "delete from unitIndexMeta where key = 'cursor'",
  [],
);

export type HoldsManyItemsRow = { many: SqlValue };
export const holdsManyItems = query<{ since: string }, HoldsManyItemsRow>(
  "select exists (\n  select 1 from json_each(?) as m\n  cross join items as i on i.libraryID = m.value ->> 0\n  limit 1 offset (select count(*) from items) / 8) as many",
  ["since"],
);

export type IndexSourceRow = { key: string; value: string };
export const indexSource = query<void, IndexSourceRow>(
  "select key, value from itemIndexSource",
  [],
);

export type IndexedItemCountRow = { count: number };
export const indexedItemCount = query<void, IndexedItemCountRow>(
  "select count(*) as count from itemIndexItems",
  [],
);

export type ItemIndexMetaRow = { key: string; value: number };
export const itemIndexMeta = query<void, ItemIndexMetaRow>(
  "select key, value from itemIndexMeta",
  [],
);

export type ItemIndexMetaValueRow = { value: number };
export const itemIndexMetaValue = query<{ key: string }, ItemIndexMetaValueRow>(
  "select value from itemIndexMeta where key = ?",
  ["key"],
);

export type ItemKeyIndexesRow = { name: string | null };
export const itemKeyIndexes = query<void, ItemKeyIndexesRow>(
  "select name from sqlite_master where type = 'index' and tbl_name = 'itemIndexItems'",
  [],
);

export type ItemRanksBelowRow = { itemID: number; rank: number | null };
export const itemRanksBelow = query<
  { match: string; below: number; limit: number },
  ItemRanksBelowRow
>(
  "select rowid as itemID, bm25(itemIndex, 2.5, 2.5, 2, 1.5, 1) as rank\nfrom itemIndex\nwhere itemIndex match ? and rowid < ?\norder by rowid desc\nlimit ?",
  ["match", "below", "limit"],
);

export type ItemRanksInRow = { itemID: number; rank: number | null };
export const itemRanksIn = query<
  { match: string; itemIDs: string },
  ItemRanksInRow
>(
  "select rowid as itemID, bm25(itemIndex, 2.5, 2.5, 2, 1.5, 1) as rank\nfrom itemIndex\nwhere itemIndex match ?\n  and +rowid in (select value from json_each(?))",
  ["match", "itemIDs"],
);

export type ItemsByZoteroKeyRow = {
  itemID: number;
  libraryID: number;
  key: string;
};
export const itemsByZoteroKey = query<
  { libraryIDs: string; key: string; limit: number },
  ItemsByZoteroKeyRow
>(
  "select d.itemID, d.libraryID, d.key\nfrom itemIndexItems as d\njoin json_each(?) as l on l.value = d.libraryID\nwhere d.key = ?\norder by d.modified desc, d.key, l.key\nlimit ?",
  ["libraryIDs", "key", "limit"],
);

export type ItemsMatchingRow = { itemID: number; libraryID: number };
export const itemsMatching = query<
  { match: string; limit: number },
  ItemsMatchingRow
>(
  "select d.itemID, d.libraryID\nfrom (select rowid from itemIndex where itemIndex match ? limit ?) as s\ncross join itemIndexItems as d on d.itemID = s.rowid",
  ["match", "limit"],
);

export type LargestItemIDRow = { last: number | null };
export const largestItemID = query<void, LargestItemIDRow>(
  "select max(itemID) as last from items",
  [],
);

export type LatestClientDateRow = { modified: string | null };
export const latestClientDate = query<
  { present: number | string | Uint8Array },
  LatestClientDateRow
>(
  "select cast(max(clientDateModified) as text) as modified from items where clientDateModified <= ?",
  ["present"],
);

export type LibraryGroupsRow = { libraryID: number; groupID: number };
export const libraryGroups = query<void, LibraryGroupsRow>(
  "select libraryID, groupID from groups",
  [],
);

export type LocalSearchRecordsRow = {
  itemID: number;
  libraryID: number;
  key: string;
  citationKey: string;
  modified: string;
  activity: number | null;
  title: SqlValue | null;
  shortTitle: SqlValue | null;
  creators: SqlValue | null;
  venue: SqlValue | null;
  year: SqlValue | null;
};
export const localSearchRecords = query<void, LocalSearchRecordsRow>(
  "select d.itemID, d.libraryID, d.key, d.citationKey, d.modified, d.activity,\n  s.title, s.shortTitle, s.creators, s.venue, s.year\nfrom itemIndexItems as d\njoin itemIndex as s on s.rowid = d.itemID\norder by d.itemID",
  [],
);

export const markSourceChanges = query<{ changes: string }, never>(
  "update itemIndexSource set value = ? where key = 'changes'",
  ["changes"],
);

export const markSourceUnfinished = query<void, never>(
  "insert or ignore into itemIndexSource (key, value) values ('unfinished', '')",
  [],
);

export type NewestItemsRow = { itemID: number; libraryID: number; key: string };
export const newestItems = query<
  { libraryIDs: string; match: string; limit: number },
  NewestItemsRow
>(
  "select d.itemID, d.libraryID, d.key\nfrom itemIndex as s\njoin itemIndexItems as d on d.itemID = s.rowid\njoin json_each(?) as l on l.value = d.libraryID\nwhere itemIndex match ?\norder by d.modified desc, d.key, l.key\nlimit ?",
  ["libraryIDs", "match", "limit"],
);

export type NextItemRangeRow = { high: number | null; count: number };
export const nextItemRange = query<
  { after: number; limit: number },
  NextItemRangeRow
>(
  "select max(itemID) as high, count(*) as count\nfrom (select itemID from items where itemID > ? order by itemID limit ?)",
  ["after", "limit"],
);

export type PendingItemCountRow = { count: number };
export const pendingItemCount = query<void, PendingItemCountRow>(
  "select count(*) as count from itemIndexPending",
  [],
);

export const queueEveryItem = query<void, never>(
  "insert into itemIndexPending (itemID)\nselect i.itemID from items as i\nwhere +i.libraryID in (select libraryID from libraries where type in ('user', 'group'))\n  and i.itemTypeID not in (select itemTypeID from itemTypesCombined where typeName in ('attachment', 'note', 'annotation'))\n  and i.itemID not in (select itemID from deletedItems)",
  [],
);

export const queueItemRange = query<{ after: number; high: number }, never>(
  "insert into itemIndexPending (itemID)\nselect i.itemID from items as i\nwhere i.itemID > ? and i.itemID <= ?\n  and +i.libraryID in (select libraryID from libraries where type in ('user', 'group'))\n  and i.itemTypeID not in (select itemTypeID from itemTypesCombined where typeName in ('attachment', 'note', 'annotation'))\n  and i.itemID not in (select itemID from deletedItems)",
  ["after", "high"],
);

export type RankedItemWindowRow = {
  itemID: number | null;
  libraryID: number | null;
  key: string | null;
  modified: string | null;
  place: SqlValue | null;
  score: number | null;
};
export const rankedItemWindow = query<
  { match: string; window: number; libraryIDs: string },
  RankedItemWindowRow
>(
  "select d.itemID, d.libraryID, d.key, d.modified, l.key as place, t.score\nfrom (\n  select rowid, bm25(itemIndex, 2.5, 2.5, 2, 1.5, 1) as score from itemIndex\n  where itemIndex match ?\n  order by score limit ?) as t\nleft join itemIndexItems as d on d.itemID = t.rowid\nleft join json_each(?) as l on l.value = d.libraryID",
  ["match", "window", "libraryIDs"],
);

export type RankedItemsRow = { itemID: number; libraryID: number; key: string };
export const rankedItems = query<
  { libraryIDs: string; match: string; limit: number },
  RankedItemsRow
>(
  "select d.itemID, d.libraryID, d.key\nfrom itemIndex as s\njoin itemIndexItems as d on d.itemID = s.rowid\njoin json_each(?) as l on l.value = d.libraryID\nwhere itemIndex match ?\norder by bm25(itemIndex, 2.5, 2.5, 2, 1.5, 1), d.modified desc, d.key, l.key\nlimit ?",
  ["libraryIDs", "match", "limit"],
);

export type RecentItemsRow = {
  itemID: number;
  libraryID: number;
  key: string;
  lastActivity: number | null;
};
export const recentItems = query<
  { libraryIDs: string; limit: number },
  RecentItemsRow
>(
  "select d.itemID, d.libraryID, d.key, d.activity as lastActivity\nfrom itemIndexItems as d\nwhere d.libraryID in (select value from json_each(?))\norder by d.activity desc, d.key\nlimit ?",
  ["libraryIDs", "limit"],
);

export type RecentItemsByKeyRow = {
  itemID: number;
  libraryID: number;
  key: string;
  lastActivity: number | null;
};
export const recentItemsByKey = query<{ keys: string }, RecentItemsByKeyRow>(
  "select d.itemID, d.libraryID, d.key, d.activity as lastActivity\nfrom json_each(?) as j\njoin itemIndexItems as d on d.key = j.value ->> 1 and d.libraryID = j.value ->> 0",
  ["keys"],
);

export type ReplicaItemIndexStateRow = { current: number; queued: SqlValue };
export const replicaItemIndexState = query<
  { version: number; tokenizer: number },
  ReplicaItemIndexStateRow
>(
  "select\n  coalesce((select value from itemIndexMeta where key = 'index') = ?\n    and (select value from itemIndexMeta where key = 'tokenizer') = ?, 0) as current,\n  exists (select 1 from sqlite_master where type = 'table' and name = 'itemIndexPending') as queued",
  ["version", "tokenizer"],
);

export type ReplicaSearchCountsRow = {
  done: number;
  pending: number;
  total: number | null;
};
export const replicaSearchCounts = query<void, ReplicaSearchCountsRow>(
  "select\n  (select count(*) from itemIndexItems) as done,\n  (select count(*) from itemIndexPending) as pending,\n  (select value from itemIndexMeta where key = 'total') as total",
  [],
);

export const requeueEveryItem = query<void, never>(
  "insert or ignore into itemIndexPending (itemID)\nselect i.itemID from items as i\nwhere +i.libraryID in (select libraryID from libraries where type in ('user', 'group'))\n  and i.itemTypeID not in (select itemTypeID from itemTypesCombined where typeName in ('attachment', 'note', 'annotation'))\n  and i.itemID not in (select itemID from deletedItems)\nunion\nselect itemID from itemIndexItems",
  [],
);

export type TablePresentRow = { present: SqlValue };
export const tablePresent = query<{ name: string }, TablePresentRow>(
  "select 1 as present from sqlite_master where type = 'table' and name = ?",
  ["name"],
);

export type TermWithPrefixRow = { found: SqlValue };
export const termWithPrefix = query<
  { libraryIDs: string; prefix: string },
  TermWithPrefixRow
>(
  "select exists (\n  select 1 from itemIndex as s\n  join itemIndexItems as d on d.itemID = s.rowid\n  join json_each(?) as l on l.value = d.libraryID\n  where itemIndex match '\"' || replace(?, '\"', '\"\"') || '\"' || '*') as found",
  ["libraryIDs", "prefix"],
);

export type UnitBuildCountsRow = { done: number; total: number };
export const unitBuildCounts = query<{ cursor: number }, UnitBuildCountsRow>(
  "select\n  (select count(*) from items where itemID <= ?) as done,\n  (select count(*) from items) as total",
  ["cursor"],
);

export type UnitBuildCursorRow = { value: number };
export const unitBuildCursor = query<void, UnitBuildCursorRow>(
  "select value from unitIndexMeta where key = 'cursor'",
  [],
);

export type UnitIndexMetaRow = { key: string; value: number };
export const unitIndexMeta = query<void, UnitIndexMetaRow>(
  "select key, value from unitIndexMeta",
  [],
);

export type UnitIndexStateRow = {
  version: number | null;
  tokenizer: number | null;
  itemTokenizer: number | null;
  cursor: number | null;
};
export const unitIndexState = query<void, UnitIndexStateRow>(
  "select\n  (select value from unitIndexMeta where key = 'version') as version,\n  (select value from unitIndexMeta where key = 'tokenizer') as tokenizer,\n  (select value from itemIndexMeta where key = 'tokenizer') as itemTokenizer,\n  (select value from unitIndexMeta where key = 'cursor') as cursor",
  [],
);

export type UnitRanksBetweenRow = { unitID: number; rank: number | null };
export const unitRanksBetween = query<
  { match: string; below: number; above: number; limit: number },
  UnitRanksBetweenRow
>(
  "select rowid as unitID, bm25(unitIndex, 2, 3, 1, 2) as rank\nfrom unitIndex\nwhere unitIndex match ? and rowid < ? and rowid > ?\norder by rowid desc\nlimit ?",
  ["match", "below", "above", "limit"],
);

export type UnitRanksInRow = { unitID: number; rank: number | null };
export const unitRanksIn = query<
  { match: string; first: number; last: number; unitIDs: string },
  UnitRanksInRow
>(
  "select rowid as unitID, bm25(unitIndex, 2, 3, 1, 2) as rank\nfrom unitIndex\nwhere unitIndex match ? and rowid >= ? and rowid <= ?\n  and +rowid in (select value from json_each(?))",
  ["match", "first", "last", "unitIDs"],
);

export type UnitsFollowChangesRow = { writes: SqlValue | null };
export const unitsFollowChanges = query<
  { version: number },
  UnitsFollowChangesRow
>(
  "select (select value from unitIndexMeta where key = 'version') = ?\n  and not exists (select 1 from unitIndexMeta where key = 'cursor' and value = 0) as writes",
  ["version"],
);

export type UnitsInWindowRow = {
  kind: string | null;
  key: string | null;
  itemID: number | null;
  attachmentID: number | null;
  parentItemID: number | null;
  libraryID: number | null;
  score: number | null;
  seen: number | null;
  ranked: number | null;
  more: number | null;
};
export const unitsInWindow = query<
  {
    match: string;
    window: number;
    take: number;
    libraryIDs: string;
    limit: number;
  },
  UnitsInWindowRow
>(
  "with f as materialized (\n  select rowid as unitID, bm25(unitIndex, 2, 3, 1, 2) as rank from unitIndex\n  where unitIndex match ? order by rowid desc limit ? + 1\n), w as materialized (\n  select unitID, rank from f order by unitID desc limit ?\n), r as materialized (\n  select unitID, rank from w\n  where rank <= ifnull((select rank from w order by rank limit 1 offset ? - 1), rank)\n), s as materialized (\n  select u.kind, u.key, u.itemID, u.libraryID, r.rank\n  from r cross join unitIndexUnits as u on u.unitID = r.unitID\n  cross join json_each(?) as l on l.value = u.libraryID\n  order by r.rank, u.key, l.key limit ?\n)\nselect null as kind, null as key, null as itemID, null as attachmentID, null as parentItemID, null as libraryID,\n  null as score, (select count(*) from w) as seen, (select count(*) from r) as ranked,\n  (select count(*) from f) > ? as more\nunion all\nselect *, null, null, null from (\n  select s.kind, s.key, s.itemID, a.itemID, p.itemID, s.libraryID, -s.rank\n  from s cross join items as i on i.itemID = s.itemID and i.key = s.key and i.libraryID = s.libraryID\n  left join itemAnnotations as n on s.kind = 'annotation' and n.itemID = i.itemID\n  left join itemAttachments as a on a.itemID = n.parentItemID\n  left join itemNotes as o on s.kind = 'note' and o.itemID = i.itemID\n  cross join items as p on p.itemID = case s.kind when 'annotation' then a.parentItemID when 'note' then o.parentItemID else i.itemID end\n  cross join itemTypesCombined as t on t.itemTypeID = p.itemTypeID\n  where t.typeName not in ('attachment', 'note', 'annotation')\n    and i.itemID not in (select itemID from deletedItems)\n    and p.itemID not in (select itemID from deletedItems)\n    and (s.kind <> 'annotation' or a.itemID not in (select itemID from deletedItems))\n  limit ?)",
  [
    "match",
    "window",
    "window",
    "take",
    "libraryIDs",
    "window",
    "window",
    "limit",
  ],
);

export type UnitsUnderPapersRow = { unitID: number };
export const unitsUnderPapers = query<
  { paperIDs: string },
  UnitsUnderPapersRow
>(
  "with p as materialized (select value as itemID from json_each(?)),\nm as (\n  select itemID from p\n  union all\n  select o.itemID from p cross join itemNotes as o on o.parentItemID = p.itemID\n  union all\n  select n.itemID from p\n  cross join itemAttachments as a on a.parentItemID = p.itemID\n  cross join itemAnnotations as n on n.parentItemID = a.itemID\n)\nselect u.unitID from m cross join unitIndexUnits as u on u.itemID = m.itemID",
  ["paperIDs"],
);

export const writeIndexSource = query<
  { directory: string; file: string; changes: string },
  never
>(
  "insert into itemIndexSource (key, value)\nvalues ('directory', ?), ('file', ?), ('changes', ?)",
  ["directory", "file", "changes"],
);

export const writeItemIndexMeta = query<{ values: string }, never>(
  "insert or replace into itemIndexMeta (key, value)\nselect key, value from json_each(?)",
  ["values"],
);

export const writeUnitIndexMeta = query<{ values: string }, never>(
  "insert or replace into unitIndexMeta (key, value)\nselect key, value from json_each(?)",
  ["values"],
);
