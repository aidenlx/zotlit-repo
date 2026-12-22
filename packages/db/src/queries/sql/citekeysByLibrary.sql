select i.itemID, i.libraryID, i.key, v.value as citekey,
  (select groupID from groups where libraryID = i.libraryID) as groupID
from itemData as t
join items as i on i.itemID = t.itemID
join itemDataValues as v on v.valueID = t.valueID
where i.libraryID = :libraryID and v.value <> ''
  and t.fieldID in (select fieldID from fieldsCombined where fieldName = 'citationKey')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by t.itemID
