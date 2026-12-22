insert into deletedItems (itemID, dateDeleted) select value, cast(:writtenAt as text) from json_each(:itemIDs)
