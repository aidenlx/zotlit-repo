select i.itemID,
  unixepoch(i.dateAdded) * 1000 as added,
  (select max(a.lastRead) * 1000
    from itemAttachments as a
    where (a.parentItemID = i.itemID or a.itemID = i.itemID) and a.linkMode in (0, 1, 2, 3)
      and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)) as read,
  (select max(unixepoch(r.dateModified)) * 1000
    from itemNotes as n join items as r on r.itemID = n.itemID
    where n.parentItemID = i.itemID
      and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)) as note,
  (select max(unixepoch(r.dateModified)) * 1000
    from itemAttachments as a
    join itemAnnotations as n on n.parentItemID = a.itemID
    join items as r on r.itemID = n.itemID
    where (a.parentItemID = i.itemID or a.itemID = i.itemID)
      and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)
      and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)) as annotation
from json_each(:itemIDs) as p
cross join items as i on i.itemID = p.value
