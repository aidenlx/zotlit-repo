select i.key, 4096
  + (select coalesce(sum(512 + 16 * (length(cast(v.value as blob)) + length(cast(f.fieldName as blob)))), 0)
    from itemData as t
    join itemDataValues as v on v.valueID = t.valueID
    join fieldsCombined as f on f.fieldID = t.fieldID
    where t.itemID = i.itemID)
  + (select coalesce(sum(512 + 16 * (coalesce(length(cast(p.firstName as blob)), 0)
      + coalesce(length(cast(p.lastName as blob)), 0))), 0)
    from itemCreators as c join creators as p on p.creatorID = c.creatorID
    where c.itemID = i.itemID) as bytes
from items as i
where i.libraryID = :libraryID and i.key in (select value from json_each(:keys))
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
  and exists (select 1 from itemTypesCombined as t where t.itemTypeID = i.itemTypeID
    and t.typeName not in ('attachment', 'note', 'annotation'))
