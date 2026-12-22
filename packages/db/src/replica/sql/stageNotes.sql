insert into replicaBuildActivity
select r.parent, unixepoch(n.dateModified) * 1000
from (select itemID, parentItemID as parent from itemNotes indexed by itemNotes_parentItemID
  where parentItemID is not null order by itemID limit -1) as r
cross join items as n on n.itemID = r.itemID
where unixepoch(n.dateModified) is not null and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)
