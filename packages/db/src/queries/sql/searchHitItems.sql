-- @type creators.fieldMode: CreatorFieldMode
select i.itemID, i.libraryID, i.itemTypeID, i.key, y.typeName,
  (select groupID from groups where libraryID = i.libraryID) as groupID,
  (select c.creatorType from itemTypeCreatorTypes as p
    join creatorTypes as c on c.creatorTypeID = p.creatorTypeID
    where p.itemTypeID = i.itemTypeID and p.primaryField = 1 limit 1) as primaryCreatorType,
  (select json_group_array(json_object('fieldID', t.fieldID, 'shown', f.fieldName,
      'value', cast(v.value as text)))
    from itemData as t
    join itemDataValues as v on v.valueID = t.valueID
    left join (select fieldID, fieldName from fieldsCombined
      where custom = 0 and fieldName in ('title', 'date', 'citationKey')) as f on f.fieldID = t.fieldID
    where t.itemID = i.itemID and (f.fieldID is not null
      or t.fieldID in (select value from json_each(:fieldIDs)))) as fields,
  (select json_group_array(json_object('firstName', p.firstName, 'lastName', p.lastName,
      'creatorType', coalesce(r.creatorType, ''), 'fieldMode', coalesce(p.fieldMode, 0))
      order by c.orderIndex)
    from itemCreators as c
    left join creators as p on p.creatorID = c.creatorID
    left join creatorTypes as r on r.creatorTypeID = c.creatorTypeID
    where c.itemID = i.itemID) as creators
from json_each(:itemIDs) as j
join items as i on i.itemID = j.value
join itemTypes as y on y.itemTypeID = i.itemTypeID
where y.typeName not in ('attachment', 'note', 'annotation')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
order by j.key
