with papers as materialized (
  select i.itemID, i.libraryID, i.key,
    unixepoch(case :field when 'dateAdded' then i.dateAdded else i.dateModified end) * 1000 as date
  from topLevelItems as i
  where +i.libraryID in (select value from json_each(:libraryIDs))
    and i.itemID > :afterItemID and i.itemID <= :throughItemID
)
select itemID, libraryID, key, date, (select count(*) from papers) as papers
from papers
order by date desc, key
limit :limit
