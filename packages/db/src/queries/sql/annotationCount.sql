select count(*) as count from itemAnnotations as n
where n.parentItemID = :parentItemID
  and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)
