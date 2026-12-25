-- @scan items: the caller needs each paper of the Libraries, in the order of the newest
select i.itemID
from items as i
join json_each(:libraryIDs) as l on l.value = +i.libraryID
where i.itemTypeID not in (
    select itemTypeID from itemTypesCombined
    where typeName in ('attachment', 'note', 'annotation'))
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by unixepoch(i.dateModified) desc, i.key, l.key
