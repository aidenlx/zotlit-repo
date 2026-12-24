select t.itemID, v.value as citationKey
from itemData as t
cross join items as i on i.itemID = t.itemID
cross join itemDataValues as v on v.valueID = t.valueID
where t.itemID > :afterItemID and t.itemID <= :throughItemID
  and +t.fieldID = (select fieldID from fieldsCombined where fieldName = 'citationKey')
  and +i.libraryID in (select value from json_each(:libraryIDs))
