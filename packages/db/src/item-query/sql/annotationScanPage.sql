select i.itemID, i.key, i.libraryID,
  unixepoch(i.dateAdded) * 1000 as dateAdded,
  unixepoch(i.dateModified) * 1000 as dateModified,
  n.sortIndex,
  f.itemID as attachmentID, f.key as attachmentKey,
  unixepoch(f.dateAdded) * 1000 as attachmentDateAdded,
  unixepoch(f.dateModified) * 1000 as attachmentDateModified,
  a.lastRead * 1000 as attachmentLastRead,
  nullif(p.itemID, a.itemID) as parentItemID, p.key as parentKey, p.itemType as parentItemType,
  unixepoch(p.dateAdded) * 1000 as parentDateAdded,
  unixepoch(p.dateModified) * 1000 as parentDateModified
from items as i
join itemAnnotations as n on n.itemID = i.itemID
join itemAttachments as a on a.itemID = n.parentItemID
join items as f on f.itemID = a.itemID
join topLevelItems as p on p.itemID = coalesce(a.parentItemID, a.itemID)
where +i.libraryID = :libraryID
  and i.itemID > :afterItemID and i.itemID <= :throughItemID
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)
order by i.itemID
limit :limit
