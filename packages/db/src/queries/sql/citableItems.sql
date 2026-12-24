select i.itemID, y.typeName as itemType,
  (select json_group_array(json_object('name', f.fieldName, 'value', v.value))
    from itemData as t
    cross join fieldsCombined as f on f.fieldID = t.fieldID
      and f.fieldName in (select value from json_each(:fieldNames))
    join itemDataValues as v on v.valueID = t.valueID
    where t.itemID = i.itemID) as fields,
  (select json_group_array(json_object('lastName', coalesce(p.lastName, ''),
      'firstName', coalesce(p.firstName, '')) order by c.orderIndex)
    from itemCreators as c
    join creators as p on p.creatorID = c.creatorID
    where c.itemID = i.itemID) as creators
from json_each(:itemIDs) as j
cross join items as i on i.itemID = j.value
join itemTypes as y on y.itemTypeID = i.itemTypeID
where i.libraryID in (select libraryID from libraries where type in ('user', 'group'))
  and y.typeName not in ('attachment', 'note', 'annotation')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by i.itemID
