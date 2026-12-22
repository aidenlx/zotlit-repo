-- @scan itemIndexItems: the index on activity gives the order, and the read stops at the limit
select d.itemID, d.libraryID, d.key, d.activity as lastActivity
from itemIndexItems as d
where d.libraryID in (select value from json_each(:libraryIDs))
order by d.activity desc, d.key
limit :limit
