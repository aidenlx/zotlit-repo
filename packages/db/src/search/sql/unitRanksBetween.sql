select rowid as unitID, bm25(unitIndex, 2, 3, 1, 2) as rank
from unitIndex
where unitIndex match :match and rowid < :below and rowid > :above
order by rowid desc
limit :limit
