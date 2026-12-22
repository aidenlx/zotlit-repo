select it.itemID
from itemTags as it
join items as i on i.itemID = it.itemID
where it.tagID = :tagID
  and +i.libraryID in (select value from json_each(:libraryIDs))
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)
limit 1
