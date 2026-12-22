select d.itemID, d.libraryID, d.key
from itemIndex as s
join itemIndexItems as d on d.itemID = s.rowid
join json_each(:libraryIDs) as l on l.value = d.libraryID
where itemIndex match :match
order by bm25(itemIndex, 2.5, 2.5, 2, 1.5, 1), d.modified desc, d.key, l.key
limit :limit
