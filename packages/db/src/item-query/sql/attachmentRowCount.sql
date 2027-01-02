select count(*) as rows
from items as i
join itemAttachments as a on a.itemID = i.itemID
join topLevelItems as p on p.itemID = coalesce(a.parentItemID, a.itemID)
where +i.libraryID = :libraryID
  and i.itemID > :afterItemID and i.itemID <= :throughItemID
  and a.linkMode in (0, 1, 2, 3)
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
