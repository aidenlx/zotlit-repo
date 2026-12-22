-- @scan itemAnnotations: a build reads each annotation one time
insert into replicaBuildHolders
select r.att, unixepoch(n.dateModified) * 1000
from (select itemID, parentItemID as att from itemAnnotations indexed by itemAnnotations_parentItemID
  order by itemID limit -1) as r
cross join items as n on n.itemID = r.itemID
where unixepoch(n.dateModified) is not null and not exists (select 1 from deletedItems as d where d.itemID = n.itemID)
