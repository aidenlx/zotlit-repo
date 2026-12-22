select n.itemID
from itemNotes as n
join items as i on i.itemID = n.itemID
where i.libraryID = :libraryID
  and not exists (select 1 from deletedItems as d where d.itemID in (n.itemID, n.parentItemID))
order by n.itemID
