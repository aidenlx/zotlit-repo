select i.itemID, i.libraryID, i.key,
  (select v.value from itemData as t join itemDataValues as v on v.valueID = t.valueID
    where t.itemID = i.itemID and t.fieldID in (
      select fieldID from fieldsCombined where fieldName = 'title'
      union all
      select m.fieldID from baseFieldMappingsCombined as m
      join fieldsCombined as b on b.fieldID = m.baseFieldID and b.fieldName = 'title'
      where m.itemTypeID = i.itemTypeID)
    limit 1) as title
from (
  select value as itemID from json_each(:itemIDs)
  union
  select k.itemID from json_each(:libraryIDs) as l
  cross join json_each(:keys) as j
  cross join items as k on k.libraryID = l.value and k.key = j.value) as n
cross join items as i on i.itemID = n.itemID
cross join itemTypesCombined as t on t.itemTypeID = i.itemTypeID
where t.typeName not in ('attachment', 'note', 'annotation')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by i.itemID
