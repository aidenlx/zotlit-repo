-- @type type: TagType
select it.itemID, t.name, it.type
from itemTags as it
join tags as t on t.tagID = it.tagID
where it.itemID in (select value from json_each(:itemIDs))
