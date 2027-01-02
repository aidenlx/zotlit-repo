select i.itemID, i.key, i.libraryID,
  unixepoch(i.dateAdded) * 1000 as dateAdded,
  unixepoch(i.dateModified) * 1000 as dateModified,
  a.lastRead * 1000 as lastRead,
  nullif(p.itemID, a.itemID) as parentItemID, p.key as parentKey, p.itemType as parentItemType,
  unixepoch(p.dateAdded) * 1000 as parentDateAdded,
  unixepoch(p.dateModified) * 1000 as parentDateModified
from topLevelItems as p
cross join itemAttachments as a on a.itemID in (
  select p.itemID union all select c.itemID from itemAttachments as c where c.parentItemID = p.itemID)
cross join items as i on i.itemID = a.itemID
where p.itemID in (select value from json_each(:itemIDs))
  and (p.itemID, i.key, i.itemID) > (:afterParentID, :afterKey, :afterItemID)
  and a.linkMode in (0, 1, 2, 3)
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by p.itemID, i.key, i.itemID
limit :limit
