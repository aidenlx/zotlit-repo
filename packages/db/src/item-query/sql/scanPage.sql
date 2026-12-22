select i.itemID, i.key, t.typeName as itemType,
  unixepoch(i.dateAdded) * 1000 as dateAdded,
  unixepoch(i.dateModified) * 1000 as dateModified
from items as i
join itemTypesCombined as t on t.itemTypeID = i.itemTypeID
where +i.libraryID = :libraryID
  and i.itemID > :afterItemID and i.itemID <= :throughItemID
  and t.typeName not in ('attachment', 'note', 'annotation')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by i.itemID
limit :limit
