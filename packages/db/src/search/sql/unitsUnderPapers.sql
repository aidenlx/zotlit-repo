with p as materialized (select value as itemID from json_each(:paperIDs)),
m as (
  select itemID from p
  union all
  select o.itemID from p cross join itemNotes as o on o.parentItemID = p.itemID
  union all
  select n.itemID from p
  cross join itemAttachments as a on a.parentItemID = p.itemID
  cross join itemAnnotations as n on n.parentItemID = a.itemID
)
select u.itemID from m cross join unitIndexUnits as u on u.itemID = m.itemID
