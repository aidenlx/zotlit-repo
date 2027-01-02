select i.itemID, i.key, i.libraryID,
  unixepoch(i.dateAdded) * 1000 as dateAdded,
  unixepoch(i.dateModified) * 1000 as dateModified,
  n.sortIndex,
  f.itemID as attachmentID, f.key as attachmentKey,
  unixepoch(f.dateAdded) * 1000 as attachmentDateAdded,
  unixepoch(f.dateModified) * 1000 as attachmentDateModified,
  a.lastRead * 1000 as attachmentLastRead,
  p.itemID as parentItemID, p.key as parentKey, t.typeName as parentItemType,
  unixepoch(p.dateAdded) * 1000 as parentDateAdded,
  unixepoch(p.dateModified) * 1000 as parentDateModified
from items as f
cross join itemAttachments as a on a.itemID = f.itemID
left join items as p on p.itemID = a.parentItemID
left join itemTypesCombined as t on t.itemTypeID = p.itemTypeID
cross join itemAnnotations as n on n.parentItemID = f.itemID
cross join items as i on i.itemID = n.itemID
where f.itemID in (select value from json_each(:itemIDs))
  and (f.itemID, f.key, n.sortIndex, i.key, i.itemID)
    > (:afterOuterID, :afterAttachmentKey, :afterSortIndex, :afterKey, :afterItemID)
  and (a.parentItemID is null or t.typeName not in ('attachment', 'note', 'annotation'))
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)
order by f.itemID, f.key, n.sortIndex, i.key, i.itemID
limit :limit
