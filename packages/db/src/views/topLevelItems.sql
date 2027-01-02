select top.itemID, top.key, top.libraryID,
  coalesce((select typeName from itemTypesCombined where itemTypeID = top.itemTypeID), '') as itemType,
  top.dateAdded, top.dateModified
from items as top
where (
    top.itemTypeID not in (
      select itemTypeID from itemTypesCombined where typeName in ('attachment', 'note', 'annotation'))
    or top.itemID in (select itemID from itemAttachments where parentItemID is null))
  and not exists (select 1 from deletedItems as trash where trash.itemID = top.itemID)
