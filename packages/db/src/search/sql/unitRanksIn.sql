-- The + keeps the list out of the full-text query: as its constraint, SQLite
-- runs the full-text query one time for each unit.
select rowid as unitID, iif(:broad, 0, bm25(unitIndex, 2, 3, 1, 2)) as rank
from unitIndex
where unitIndex match :match and rowid >= :first and rowid <= :last
  and +rowid in (select value from json_each(:unitIDs))
