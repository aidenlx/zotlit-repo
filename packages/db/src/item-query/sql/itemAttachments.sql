select i.itemID, i.key, i.libraryID,
  unixepoch(i.dateAdded) * 1000 as dateAdded,
  unixepoch(i.dateModified) * 1000 as dateModified,
  a.lastRead * 1000 as lastRead,
  p.itemID as parentItemID, p.key as parentKey, t.typeName as parentItemType,
  unixepoch(p.dateAdded) * 1000 as parentDateAdded,
  unixepoch(p.dateModified) * 1000 as parentDateModified
from items as p
cross join itemTypesCombined as t on t.itemTypeID = p.itemTypeID
cross join itemAttachments as a on a.parentItemID = p.itemID
cross join items as i on i.itemID = a.itemID
where p.itemID in (select value from json_each(:itemIDs))
  and (p.itemID, i.key, i.itemID) > (:afterParentID, :afterKey, :afterItemID)
  and t.typeName not in ('attachment', 'note', 'annotation')
  and a.linkMode in (0, 1, 2, 3)
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)
order by p.itemID, i.key, i.itemID
limit :limit
