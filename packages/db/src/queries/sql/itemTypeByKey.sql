select t.typeName
from items as i
join itemTypes as t on t.itemTypeID = i.itemTypeID
where i.libraryID = :libraryID and i.key = :key
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
