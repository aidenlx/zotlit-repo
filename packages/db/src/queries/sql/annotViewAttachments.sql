select a.itemID, i.key, a.path,
  (select groupID from groups where libraryID = p.libraryID) as groupID,
  (select count(*) from itemAnnotations as n
    where n.parentItemID = a.itemID
      and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)) as annotCount
from items as p
join itemAttachments as a on a.parentItemID = p.itemID
join items as i on i.itemID = a.itemID
where p.libraryID = :libraryID and p.key = :key
  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)
