-- @scan itemIndexItems: Zotero has no index on dateAdded, and one sort of all papers is faster than a read of their records
select d.itemID, d.libraryID
from itemIndexItems as d
cross join items as i on i.itemID = d.itemID
order by unixepoch(i.dateAdded) desc, d.key
limit :limit
