select i.itemID, i.key, i.dateModified
from items as i
join itemTypes as t on t.itemTypeID = i.itemTypeID
where +i.libraryID = :libraryID and i.itemID >= :from and i.itemID < :to
  and t.typeName not in ('attachment', 'note', 'annotation')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by i.itemID
