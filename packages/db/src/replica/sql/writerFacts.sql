-- @scan replicaPending: it holds only the objects that wait for a parent
-- @scan replicaSkipped: it holds only the objects that the replica refused
select
  (select foreign_keys from pragma_foreign_keys) as foreignKeys,
  (select coalesce(max(itemID), 0) from items) as lastItemID,
  (select coalesce(max(collectionID), 0) from collections) as lastCollectionID,
  (select coalesce(max(valueID), 0) + 1 from itemDataValues) as nextValueID,
  (select coalesce(max(creatorID), 0) + 1 from creators) as nextCreatorID,
  (select count(*) from replicaPending where objectType = 'item') as pendingItems,
  (select count(*) from replicaPending where objectType = 'collection') as pendingCollections,
  (select count(*) from replicaSkipped) as skipped,
  exists (select 1 from sqlite_schema where name = 'itemIndex') as search,
  exists (select 1 from sqlite_schema where name = 'itemEnds') as hasEnds,
  exists (select 1 from sqlite_schema where name = 'replicaBuildSearch') as staged,
  exists (select 1 from sqlite_schema where name = 'unitIndexMeta') as units,
  (select version from version where schema = 'globalSchema') as vocabulary
