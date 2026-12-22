-- @scan replicaBuildActivity: the end of a build takes each staged row
update itemIndexItems set activity = x.v
from (select parentItemID as id, max(activity) as v from replicaBuildActivity group by parentItemID) as x
where itemIndexItems.itemID = x.id
  and (itemIndexItems.activity is null or x.v > itemIndexItems.activity)
