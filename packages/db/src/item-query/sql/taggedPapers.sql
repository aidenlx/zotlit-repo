select i.libraryID,
  coalesce(
    (select coalesce(a.parentItemID, a.itemID)
      from itemAnnotations as n join itemAttachments as a on a.itemID = n.parentItemID
      where n.itemID = it.itemID),
    (select parentItemID from itemAttachments where itemID = it.itemID),
    (select parentItemID from itemNotes where itemID = it.itemID),
    it.itemID) as paperID
from itemTags as it
join items as i on i.itemID = it.itemID
where it.tagID = (select tagID from tags where name = :name)
limit :limit
