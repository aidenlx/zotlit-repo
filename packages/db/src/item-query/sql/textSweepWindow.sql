select distinct d.itemID
from itemData as d
cross join itemDataValues as v on v.valueID = d.valueID
cross join items as i on i.itemID = d.itemID
where d.itemID > :afterItemID and d.itemID <= :throughItemID
  and +d.fieldID in (select value from json_each(:fieldIDs))
  and (typeof(v.value) <> 'text' or instr(v.value, char(0)) > 0 or v.value like :pattern)
  and +i.libraryID = :libraryID
order by d.itemID
limit :limit
