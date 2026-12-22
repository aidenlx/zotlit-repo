-- @scan items: Zotero has no index on this date, and Zotero 9 has no other mark of a change
select cast(max(clientDateModified) as text) as modified from items where clientDateModified <= :present
