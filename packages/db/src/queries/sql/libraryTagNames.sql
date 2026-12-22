select distinct t.name
from items as i
join itemTags as a on a.itemID = i.itemID
join tags as t on t.tagID = a.tagID
where i.libraryID = :libraryID
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
