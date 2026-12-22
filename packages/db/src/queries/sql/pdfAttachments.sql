-- @scan itemAttachments: one read gives the PDFs of the whole database, with the annotated ones first
select a.itemID, i.libraryID, i.key,
  (select groupID from groups where libraryID = i.libraryID) as groupID
from itemAttachments as a
join items as i on i.itemID = a.itemID
where a.contentType = 'application/pdf' and a.linkMode <> 3 and a.parentItemID is not null
  and not exists (select 1 from deletedItems as d where d.itemID in (a.itemID, a.parentItemID))
order by exists (select 1 from itemAnnotations as n where n.parentItemID = a.itemID) desc,
  i.dateAdded desc, a.itemID desc
