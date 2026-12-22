select n.itemID, n.parentItemID, n.title, n.note,
  i.key, i.libraryID, i.dateAdded, i.dateModified,
  (select groupID from groups where libraryID = i.libraryID) as groupID
from items as i
join itemNotes as n on n.itemID = i.itemID
where i.libraryID = :libraryID and i.key in (select value from json_each(:keys))
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
