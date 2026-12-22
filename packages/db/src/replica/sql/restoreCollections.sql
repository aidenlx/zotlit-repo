delete from deletedCollections where collectionID in (select value from json_each(:collectionIDs))
