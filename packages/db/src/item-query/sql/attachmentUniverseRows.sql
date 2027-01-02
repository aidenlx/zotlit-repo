select i.itemID, i.key, i.libraryID,
  unixepoch(i.dateAdded) * 1000 as dateAdded,
  unixepoch(i.dateModified) * 1000 as dateModified,
  a.lastRead * 1000 as lastRead,
  nullif(p.itemID, a.itemID) as parentItemID, p.key as parentKey, p.itemType as parentItemType,
  unixepoch(p.dateAdded) * 1000 as parentDateAdded,
  unixepoch(p.dateModified) * 1000 as parentDateModified
from items as i
join itemAttachments as a on a.itemID = i.itemID
join topLevelItems as p on p.itemID = coalesce(a.parentItemID, a.itemID)
where +i.libraryID = :libraryID
  and i.itemID in (select value from json_each(:itemIDs))
  and a.linkMode in (0, 1, 2, 3)
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by i.itemID
