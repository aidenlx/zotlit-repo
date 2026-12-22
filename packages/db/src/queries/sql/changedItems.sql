-- @scan items: a change can be on any row, and Zotero has no index on its marks
-- For `clientVersion`, see itemMarks.sql.
with mark(markedLibraryID, markedVersion, markedClientVersion) as materialized (
  select cast(key as integer), value ->> 0, value ->> 1 from json_each(:versions)
), changed as (
  select i.itemID, i.libraryID, i.key
  from items as i
  natural left join (select 0 as clientVersion)
  left join mark on markedLibraryID = i.libraryID
  where i.itemID > :lastItemID or i.clientDateModified >= :modified
    or i.version > coalesce(markedVersion, -1)
    or clientVersion > coalesce(markedClientVersion, -1)
)
select c.key, p.key as parentKey, g.groupID
from changed as c
left join itemAttachments as a on a.itemID = c.itemID
left join itemNotes as n on n.itemID = c.itemID
left join items as p on p.itemID = coalesce(a.parentItemID, n.parentItemID)
left join groups as g on g.libraryID = c.libraryID
limit :limit
