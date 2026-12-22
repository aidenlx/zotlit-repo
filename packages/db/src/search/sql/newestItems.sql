select d.itemID, d.libraryID, d.key
from itemIndex as s
join itemIndexItems as d on d.itemID = s.rowid
join json_each(:libraryIDs) as l on l.value = d.libraryID
where itemIndex match :match
order by d.modified desc, d.key, l.key
limit :limit
