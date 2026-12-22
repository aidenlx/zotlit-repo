-- Link mode 3 is a linked URL: Zotero keeps its address in the field `url`.
-- @type linkMode: LinkMode
-- @nullable libraryID
select
  a.itemID, a.parentItemID, a.contentType, a.linkMode,
  case a.linkMode when 3 then
    (select v.value from itemData as t join itemDataValues as v on v.valueID = t.valueID
      where t.itemID = a.itemID
        and t.fieldID in (select fieldID from fieldsCombined where fieldName = 'url')
      limit 1)
    else a.path end as path,
  i.key, i.libraryID, i.dateAdded, i.dateModified,
  (select groupID from groups where libraryID = i.libraryID) as groupID,
  (select key from items where itemID = a.parentItemID) as parentKey
from itemAttachments as a
join items as i on i.itemID = a.itemID
where a.itemID in (
    select itemID from itemAttachments
    where parentItemID in (select value from json_each(:parentItemIDs))
    union all
    select value from json_each(:itemIDs)
    union all
    select itemID from items
    where libraryID = :libraryID and key in (select value from json_each(:keys)))
  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)
order by a.itemID
