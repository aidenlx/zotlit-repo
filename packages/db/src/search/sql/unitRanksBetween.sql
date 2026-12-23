select rowid as unitID, iif(:broad, 0, bm25(unitIndex, 2, 3, 1, 2)) as rank
from unitIndex
where unitIndex match :match and rowid < :below and rowid > :above
order by rowid desc
limit :limit
