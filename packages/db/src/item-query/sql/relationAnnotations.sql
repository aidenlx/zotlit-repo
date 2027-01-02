select distinct f.itemID as attachmentID, p.itemID as topLevelItemID
from itemAttachments as a
join items as f on f.itemID = a.itemID
join topLevelItems as p on p.itemID = coalesce(a.parentItemID, a.itemID)
join itemAnnotations as n on n.parentItemID = f.itemID
join items as i on i.itemID = n.itemID
where +i.libraryID = :libraryID
  and i.itemID in (select value from json_each(:itemIDs))
  and not exists (select 1 from deletedItems as d where d.itemID = f.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
