insert into collectionItems (collectionID, itemID, orderIndex)
with m as materialized (
  select c.collectionID as collectionID, j.value ->> 0 as itemID, j.key as position
  from json_each(:rows) as j
  cross join collections as c on c.libraryID = :libraryID and c.key = j.value ->> 1
  where not exists (select 1 from collectionItems as x
    where x.collectionID = c.collectionID and x.itemID = j.value ->> 0)),
base as materialized (
  select collectionID, (select coalesce(max(orderIndex) + 1, 0) from collectionItems as x
    where x.collectionID = m.collectionID) as start from m group by collectionID)
select m.collectionID, m.itemID, base.start + row_number() over (partition by m.collectionID order by m.position) - 1
from m join base using (collectionID)
