select rowid as itemID, bm25(unitIndex, 2, 3, 1, 2) as rank
from unitIndex
where unitIndex match :match and rowid < :below
order by rowid desc
limit :limit
