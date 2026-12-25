select p.itemID
from items as p
where p.itemID in (select value from json_each(:itemIDs))
  and exists (
    select 1
    from itemAttachments as a
    cross join itemAnnotations as n on n.parentItemID = a.itemID
    where a.parentItemID = p.itemID
      and (n.color in (select value from json_each(:stored))
        or upper(n.color) in (select value from json_each(:named)))
      and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)
      and not exists (select 1 from deletedItems as d where d.itemID = n.itemID))
