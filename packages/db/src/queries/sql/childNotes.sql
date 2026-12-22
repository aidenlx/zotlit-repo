select n.itemID, n.parentItemID, n.title,
  i.key, i.libraryID, i.dateModified,
  (select groupID from groups where libraryID = i.libraryID) as groupID,
  exists (select 1 from deletedItems as d where d.itemID = n.itemID) as trashed
from itemNotes as n
join items as i on i.itemID = n.itemID
where n.itemID in (
    select itemID from itemNotes
    where parentItemID in (select value from json_each(:parentItemIDs))
    union all
    select value from json_each(:itemIDs))
order by n.itemID
