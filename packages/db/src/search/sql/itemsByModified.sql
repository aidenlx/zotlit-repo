select d.itemID, d.libraryID, d.key
from itemIndexItems as d
where d.libraryID in (select value from json_each(:libraryIDs))
order by d.modified desc, d.key
limit :limit
