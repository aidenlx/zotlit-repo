select a.itemID from itemAttachments as a
where a.itemID > :afterItemID
  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)
order by a.itemID
limit :limit
