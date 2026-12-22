-- @scan items: the marks are the maximum of each Library, and Zotero has no index on them
-- `clientVersion` is a column of Zotero 10. On Zotero 9 the natural join has no
-- common column, and the name is the 0 of the second source.
select i.libraryID, max(i.version) as version, max(clientVersion) as clientVersion,
  count(*) as items, max(i.itemID) as lastItemID, cast(max(i.clientDateModified) as text) as modified
from items as i not indexed
natural left join (select 0 as clientVersion)
group by i.libraryID
