select i.itemID
from itemAttachments as a
cross join topLevelItems as i on i.itemID = a.itemID
where a.parentItemID is null
  and +i.libraryID = :libraryID
