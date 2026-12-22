select t.tagID
from tags as t
where t.tagID in (select value from json_each(:tagIDs))
  and exists (
    select 1
    from itemTags as it
    join items as i on i.itemID = it.itemID
    where it.tagID = t.tagID
      and +i.libraryID in (select value from json_each(:libraryIDs))
      and not exists (select 1 from deletedItems as d where d.itemID = i.itemID))
