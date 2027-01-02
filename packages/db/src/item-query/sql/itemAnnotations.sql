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
from topLevelItems as p
cross join itemAttachments as a on a.itemID in (
  select p.itemID union all select c.itemID from itemAttachments as c where c.parentItemID = p.itemID)
cross join items as f on f.itemID = a.itemID
cross join itemAnnotations as n on n.parentItemID = f.itemID
cross join items as i on i.itemID = n.itemID
where p.itemID in (select value from json_each(:itemIDs))
  and (p.itemID, f.key, n.sortIndex, i.key, i.itemID)
    > (:afterOuterID, :afterAttachmentKey, :afterSortIndex, :afterKey, :afterItemID)
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)
order by p.itemID, f.key, n.sortIndex, i.key, i.itemID
limit :limit
