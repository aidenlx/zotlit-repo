select d.itemID, i.itemTypeID, d.fieldID,
  case typeof(v.value) when 'integer' then cast(v.value as text) else v.value end as value
from itemData as d
join items as i on i.itemID = d.itemID
join itemDataValues as v on v.valueID = d.valueID
where d.itemID in (select value from json_each(:itemIDs))
  and d.fieldID in (select value from json_each(:fieldIDs))
