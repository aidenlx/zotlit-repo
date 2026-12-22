-- @scan itemIndexItems: a build queues each indexed item
-- @scan items: a build queues each item
insert or ignore into itemIndexPending (itemID)
select i.itemID from items as i
where +i.libraryID in (select libraryID from libraries where type in ('user', 'group'))
  and i.itemTypeID not in (select itemTypeID from itemTypesCombined where typeName in ('attachment', 'note', 'annotation'))
  and i.itemID not in (select itemID from deletedItems)
union
select itemID from itemIndexItems
