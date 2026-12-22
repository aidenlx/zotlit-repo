-- An annotation without either fact is most of a Library and can have no lock, so it is not in the answer.
select t.key as attachmentKey, i.key, a.isExternal, g.createdByUserID,
  (select groupID from groups where libraryID = t.libraryID) as groupID
from items as t
join itemAnnotations as a on a.parentItemID = t.itemID
join items as i on i.itemID = a.itemID
left join groupItems as g on g.itemID = a.itemID
where t.itemID in (
    select itemID from items
    where libraryID = :libraryID and key in (select value from json_each(:attachmentKeys)))
  and (a.isExternal <> 0 or g.createdByUserID is not null)
  and not exists (select 1 from deletedItems as d where d.itemID in (a.itemID, t.itemID))
