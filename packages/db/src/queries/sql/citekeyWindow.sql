select t.itemID, i.libraryID, i.key, v.value as citekey
from itemData as t
join items as i on i.itemID = t.itemID
join itemDataValues as v on v.valueID = t.valueID
where t.itemID > :afterItemID and t.itemID <= :throughItemID
  and v.value <> ''
  and not exists (select 1 from deletedItems as d where d.itemID = t.itemID)
  and +t.fieldID = (select fieldID from fieldsCombined where fieldName = 'citationKey')
order by t.itemID
