select i.itemID, i.libraryID, i.key,
  (select groupID from groups where libraryID = i.libraryID) as groupID,
  (select v.value from itemData as t join itemDataValues as v on v.valueID = t.valueID
    where t.itemID = i.itemID
      and t.fieldID in (select fieldID from fieldsCombined where fieldName = 'title')
    limit 1) as title
from items as i
where i.itemID in (select value from json_each(:itemIDs))
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
