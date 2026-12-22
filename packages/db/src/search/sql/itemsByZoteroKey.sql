select d.itemID, d.libraryID, d.key
from itemIndexItems as d
join json_each(:libraryIDs) as l on l.value = d.libraryID
where d.key = :key
order by d.modified desc, d.key, l.key
limit :limit
