select d.itemID, d.libraryID, d.key, d.modified, l.key as place, t.score
from (
  select rowid, bm25(itemIndex, 2.5, 2.5, 2, 1.5, 1) as score from itemIndex
  where itemIndex match :match
  order by score limit :window) as t
left join itemIndexItems as d on d.itemID = t.rowid
left join json_each(:libraryIDs) as l on l.value = d.libraryID
