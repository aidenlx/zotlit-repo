select it.itemID, t.name
from itemTags as it
join tags as t on t.tagID = it.tagID
where it.itemID in (select value from json_each(:itemIDs))
