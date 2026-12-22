delete from itemTags where itemID in (select value from json_each(:itemIDs)) returning tagID
