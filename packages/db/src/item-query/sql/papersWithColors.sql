with files as not materialized (
  select a.itemID, a.parentItemID
  from itemAttachments as a
  where exists (
      select 1
      from itemAnnotations as n
      where n.parentItemID = a.itemID
        and (n.color in (select value from json_each(:stored))
          or upper(n.color) in (select value from json_each(:named)))
        and not exists (select 1 from deletedItems as d where d.itemID = n.itemID))
    and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)
)
select p.itemID
from items as p
where p.itemID in (select value from json_each(:itemIDs))
  and (exists (select 1 from files as f where f.parentItemID = p.itemID)
    or p.itemTypeID = (select itemTypeID from itemTypesCombined where typeName = 'attachment')
      and exists (select 1 from files as f where f.itemID = p.itemID))
