-- @scan items: the count of all items
select count(*) as count
from items as i
join itemTypes as t on t.itemTypeID = i.itemTypeID
join libraries as l on l.libraryID = i.libraryID
where l.type in ('user', 'group')
  and t.typeName not in ('attachment', 'note', 'annotation')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
