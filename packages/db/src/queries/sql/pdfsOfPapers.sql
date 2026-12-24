select a.itemID, i.key, i.libraryID, a.parentItemID as paperID
from json_each(:paperIDs) as p
cross join itemAttachments as a on a.parentItemID = p.value
cross join items as i on i.itemID = a.itemID
where a.contentType = 'application/pdf' and a.linkMode <> 3
  and not exists (select 1 from deletedItems as d where d.itemID in (a.itemID, a.parentItemID))
