-- `cross join` starts at the value: from the Library, SQLite reads each of its items.
-- The column `itemData.valueID` has no type, so its index serves only a value with no type (`+`).
select t.itemID
from itemDataValues as v
cross join itemData as t on t.valueID = +v.valueID
cross join items as i on i.itemID = t.itemID
where v.value = cast(:citekey as text) and i.libraryID = :libraryID
  and +t.fieldID in (select fieldID from fieldsCombined where fieldName = 'citationKey')
  and not exists (select 1 from deletedItems as d where d.itemID = t.itemID)
limit 1
