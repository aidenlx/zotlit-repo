-- @scan itemIndexItems: the index on activity gives the order, and the read stops at the limit
select itemID, libraryID, key, activity
from itemIndexItems
where libraryID in (select value from json_each(:libraryIDs))
order by activity desc, key
limit :limit
