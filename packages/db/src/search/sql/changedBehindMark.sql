-- @scan itemIndexItems: it compares each indexed item with its source, and stops at the first change
-- @scan items: it looks for an item that the index lacks, and stops at the first
select 1 as changed
from itemIndexItems as k
cross join items as i on i.itemID = k.itemID
where k.modified is not i.dateModified
union all
select 1 from items as i
where +i.libraryID in (select libraryID from libraries where type in ('user', 'group'))
  and i.itemTypeID not in (select itemTypeID from itemTypesCombined where typeName in ('attachment', 'note', 'annotation'))
  and i.itemID not in (select itemID from deletedItems)
  and i.itemID not in (select itemID from itemIndexItems)
  and i.itemID not in (select itemID from itemIndexPending)
limit 1
