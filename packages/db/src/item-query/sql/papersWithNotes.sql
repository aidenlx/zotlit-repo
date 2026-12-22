select p.itemID
from items as p
where p.itemID in (select value from json_each(:itemIDs))
  and exists (
    select 1
    from itemNotes as n
    where n.parentItemID = p.itemID
      and not exists (select 1 from deletedItems as d where d.itemID = n.itemID))
