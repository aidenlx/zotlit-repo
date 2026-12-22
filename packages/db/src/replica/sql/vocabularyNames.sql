select 'itemType' as kind, typeName as name, itemTypeID as id from itemTypesCombined where custom = 0
union all
select 'field', fieldName, fieldID from fieldsCombined where custom = 0
union all
select 'creatorType', creatorType, creatorTypeID from creatorTypes
