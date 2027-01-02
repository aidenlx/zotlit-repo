select distinct p.itemID
from itemAttachments as a
join items as f on f.itemID = a.itemID
join topLevelItems as p on p.itemID = coalesce(a.parentItemID, a.itemID)
where +f.libraryID = :libraryID
  and f.itemID in (select value from json_each(:itemIDs))
  and a.linkMode in (0, 1, 2, 3)
  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)
