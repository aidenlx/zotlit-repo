-- @scan replicaBuildHolders: the end of a build takes each staged row
insert into replicaBuildActivity
select a.parentItemID, y.v
from (select attachmentID as att, max(activity) as v from replicaBuildHolders group by attachmentID) as y
cross join itemAttachments as a on a.itemID = y.att
where a.parentItemID is not null and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)
