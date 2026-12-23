-- The + keeps the list out of the full-text query: as its constraint, SQLite
-- runs the full-text query one time for each item.
select rowid as itemID, iif(:broad, 0, bm25(itemIndex, 2.5, 2.5, 2, 1.5, 1)) as rank
from itemIndex
where itemIndex match :match
  and +rowid in (select value from json_each(:itemIDs))
