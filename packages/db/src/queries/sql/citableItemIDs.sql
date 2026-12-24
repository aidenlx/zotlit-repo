select i.itemID
from items as i
join itemTypes as y on y.itemTypeID = i.itemTypeID
where i.itemID > :after
  and +i.libraryID in (select libraryID from libraries where type in ('user', 'group'))
  and y.typeName not in ('attachment', 'note', 'annotation')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by i.itemID limit :limit
