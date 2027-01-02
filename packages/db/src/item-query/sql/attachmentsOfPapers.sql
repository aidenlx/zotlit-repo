select i.itemID
from itemAttachments as a
join items as i on i.itemID = a.itemID
join topLevelItems as p on p.itemID = a.parentItemID
where +i.libraryID = :libraryID
  and a.parentItemID in (select value from json_each(:itemIDs))
  and a.linkMode in (0, 1, 2, 3)
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
limit :limit
