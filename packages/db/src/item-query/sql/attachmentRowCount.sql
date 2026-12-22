select count(*) as rows
from items as i
join itemAttachments as a on a.itemID = i.itemID
join items as p on p.itemID = a.parentItemID
join itemTypesCombined as t on t.itemTypeID = p.itemTypeID
where +i.libraryID = :libraryID
  and i.itemID > :afterItemID and i.itemID <= :throughItemID
  and t.typeName not in ('attachment', 'note', 'annotation')
  and a.linkMode in (0, 1, 2, 3)
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)
