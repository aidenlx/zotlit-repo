-- @scan itemIndexItems: the index on modified gives the order, and the read stops at the limit
select d.itemID, d.libraryID
from itemIndexItems as d
order by d.modified desc, d.key
limit :limit
