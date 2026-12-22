select i.itemID
from itemAttachments as a
join items as i on i.itemID = a.itemID
join items as p on p.itemID = a.parentItemID
join itemTypesCombined as t on t.itemTypeID = p.itemTypeID
where +i.libraryID = :libraryID
  and a.parentItemID in (select value from json_each(:itemIDs))
  and t.typeName not in ('attachment', 'note', 'annotation')
  and a.linkMode in (0, 1, 2, 3)
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
  and not exists (select 1 from deletedItems as d where d.itemID = p.itemID)
limit :limit
