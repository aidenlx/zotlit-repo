with recursive doomed(itemID) as (
  select itemID from items where libraryID = :libraryID and key in (select value from json_each(:keys))
  union select child.itemID from itemAttachments as child join doomed on child.parentItemID = doomed.itemID
  union select child.itemID from itemNotes as child join doomed on child.parentItemID = doomed.itemID
  union select child.itemID from itemAnnotations as child join doomed on child.parentItemID = doomed.itemID
)
select d.itemID as id, i.key from doomed as d cross join items as i using (itemID)
