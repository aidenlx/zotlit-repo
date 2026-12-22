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
from items as i
join itemAnnotations as n on n.itemID = i.itemID
join itemAttachments as a on a.itemID = n.parentItemID
join items as f on f.itemID = a.itemID
join items as p on p.itemID = a.parentItemID
join itemTypesCombined as t on t.itemTypeID = p.itemTypeID
where +i.libraryID = :libraryID
  and i.itemID > :afterItemID and i.itemID <= :throughItemID
  and t.typeName not in ('attachment', 'note', 'annotation')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)
order by i.itemID
limit :limit
