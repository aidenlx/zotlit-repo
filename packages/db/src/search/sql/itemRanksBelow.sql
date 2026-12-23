select rowid as itemID, iif(:broad, 0, bm25(itemIndex, 2.5, 2.5, 2, 1.5, 1)) as rank
from itemIndex
where itemIndex match :match and rowid < :below
order by rowid desc
limit :limit
