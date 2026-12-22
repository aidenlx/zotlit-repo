select v.value as citekey
from items as i
join itemData as t on t.itemID = i.itemID
join itemDataValues as v on v.valueID = t.valueID
where i.libraryID = :libraryID and i.key = :key
  and t.fieldID in (select fieldID from fieldsCombined where fieldName = 'citationKey')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
limit 1
