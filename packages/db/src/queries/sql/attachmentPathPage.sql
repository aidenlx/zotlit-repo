-- An attachment with no link mode or with a linked URL (3) names no file.
-- @type linkMode: LinkMode
select a.itemID, i.key, a.linkMode, a.contentType, a.path,
  (select groupID from groups where libraryID = i.libraryID) as groupID,
  (select key from items where itemID = a.parentItemID) as parentKey
from itemAttachments as a
join items as i on i.itemID = a.itemID
where a.itemID > :afterItemID
  and a.linkMode <> 3
  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)
order by a.itemID
limit :limit
