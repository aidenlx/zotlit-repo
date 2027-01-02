select i.itemID, i.key, i.libraryID,
  unixepoch(i.dateAdded) * 1000 as dateAdded,
  unixepoch(i.dateModified) * 1000 as dateModified,
  n.sortIndex,
  f.itemID as attachmentID, f.key as attachmentKey,
  unixepoch(f.dateAdded) * 1000 as attachmentDateAdded,
  unixepoch(f.dateModified) * 1000 as attachmentDateModified,
  a.lastRead * 1000 as attachmentLastRead
from items as f
cross join itemAttachments as a on a.itemID = f.itemID
cross join itemAnnotations as n on n.parentItemID = f.itemID
cross join items as i on i.itemID = n.itemID
where f.libraryID = :libraryID and f.key = :key and a.parentItemID is null
  and n.itemID > :afterItemID
  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by n.itemID
limit :limit
