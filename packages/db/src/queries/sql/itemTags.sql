-- @type type: TagType
select a.itemID, a.type, t.tagID, t.name
from itemTags as a
join tags as t on t.tagID = a.tagID
where a.itemID in (select value from json_each(:itemIDs))
  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)
