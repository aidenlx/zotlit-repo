with papers as materialized (
  select i.itemID, i.libraryID, i.key,
    unixepoch(case :field when 'dateAdded' then i.dateAdded else i.dateModified end) * 1000 as date
  from items as i
  where +i.libraryID in (select value from json_each(:libraryIDs))
    and i.itemID > :afterItemID and i.itemID <= :throughItemID
    and i.itemTypeID not in (
      select itemTypeID from itemTypesCombined
      where typeName in ('attachment', 'note', 'annotation'))
    and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
)
select itemID, libraryID, key, date, (select count(*) from papers) as papers
from papers
order by date desc, key
limit :limit
