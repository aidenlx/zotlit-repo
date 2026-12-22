select min(itemID) as min, max(itemID) as max from items where libraryID = :libraryID
