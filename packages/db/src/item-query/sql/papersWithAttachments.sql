select p.itemID
from items as p
where p.itemID in (select value from json_each(:itemIDs))
  and exists (
    select 1
    from itemAttachments as a
    where a.parentItemID = p.itemID
      and a.linkMode in (0, 1, 2, 3)
      and not exists (select 1 from deletedItems as d where d.itemID = a.itemID))
