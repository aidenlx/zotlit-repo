-- `JSON.parse` rounds an integer beyond 2^53, so an integer value goes in as text.
-- A real goes in as a number, because `cast` writes the real 2024 as `2024.0`.
-- @type creators.fieldMode: CreatorFieldMode
-- @nullable libraryID
select
  i.itemID, i.libraryID, i.key, i.dateAdded, i.dateModified, i.itemTypeID, y.typeName,
  (select groupID from groups where libraryID = i.libraryID) as groupID,
  (select c.creatorType from itemTypeCreatorTypes as p
    join creatorTypes as c on c.creatorTypeID = p.creatorTypeID
    where p.itemTypeID = i.itemTypeID and p.primaryField = 1 limit 1) as primaryCreatorType,
  (select json_group_array(json_object('fieldID', f.fieldID, 'name', f.fieldName, 'custom', f.custom,
      'value', case typeof(v.value) when 'integer' then cast(v.value as text) else v.value end))
    from itemData as t
    cross join fieldsCombined as f on f.fieldID = t.fieldID
    left join itemDataValues as v on v.valueID = t.valueID
    where t.itemID = i.itemID) as fields,
  (select json_group_array(json_object('firstName', p.firstName, 'lastName', p.lastName,
      'creatorType', coalesce(r.creatorType, ''), 'fieldMode', coalesce(p.fieldMode, 0))
      order by c.orderIndex)
    from itemCreators as c
    left join creators as p on p.creatorID = c.creatorID
    left join creatorTypes as r on r.creatorTypeID = c.creatorTypeID
    where c.itemID = i.itemID) as creators
from items as i
join itemTypes as y on y.itemTypeID = i.itemTypeID
where i.itemID in (
    select value from json_each(:itemIDs)
    union all
    select itemID from items
    where libraryID = :libraryID and key in (select value from json_each(:keys)))
  and y.typeName not in ('attachment', 'note', 'annotation')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
