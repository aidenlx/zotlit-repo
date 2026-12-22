delete from itemDataValues
where valueID in (select valueID from itemData where itemID in (select value from json_each(:itemIDs)))
