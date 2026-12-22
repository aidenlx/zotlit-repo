-- An integer goes in as text, as in items.sql.
-- @type creators.fieldMode: CreatorFieldMode
select i.key, i.libraryID,
  (select c.creatorType from itemTypeCreatorTypes as p
    join creatorTypes as c on c.creatorTypeID = p.creatorTypeID
    where p.itemTypeID = i.itemTypeID and p.primaryField = 1 limit 1) as primaryCreatorType,
  (select json_group_array(json_object('name', f.fieldName,
      'value', case typeof(v.value) when 'integer' then cast(v.value as text) else v.value end))
    from itemData as t
    cross join fieldsCombined as f on f.fieldID = t.fieldID
    left join itemDataValues as v on v.valueID = t.valueID
    where t.itemID = i.itemID
      and t.fieldID in (select fieldID from fieldsCombined
        where custom = 0 and fieldName in ('title', 'shortTitle', 'date'))) as fields,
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
    select itemID from items
    where libraryID = :libraryID and key in (select value from json_each(:keys)))
  and y.typeName not in ('attachment', 'note', 'annotation')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
