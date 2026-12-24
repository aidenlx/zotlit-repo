select itemID, key from items
where libraryID = :libraryID and key in (select value from json_each(:keys))
