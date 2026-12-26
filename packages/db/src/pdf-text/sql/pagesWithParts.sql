-- @nullable itemIDs
-- @nullable others
-- @nullable excluded
-- @nullable known
-- The subquery gives its order to the rows, so the limit stops the joins. The "limit -1" keeps SQLite from dropping that order.
with found as materialized (
  select x.rowid as pageID, count(*) as parts
  from json_each(:parts) as j cross join pageIndex as x
  where x.pageIndex match j.value
  group by x.rowid having count(*) >= :least)
select f.itemID, f.libraryID, f.key, u.pageIndex
from (
  select pageID from found
  where (:others is null or pageID in (select rowid from pageIndex where pageIndex match :others))
    and (:excluded is null or pageID not in (select rowid from pageIndex where pageIndex match :excluded))
    and (:known is null or pageID not in (select rowid from pageIndex where pageIndex match :known))
  order by parts desc, pageID limit -1) as b
cross join pageUnit as u on u.pageID = b.pageID
cross join pdfFile as f on f.textID = u.textID and f.sourceID = :sourceID
where f.libraryID in (select value from json_each(:libraryIDs))
  and (:itemIDs is null or f.itemID in (select value from json_each(:itemIDs)))
limit :limit
