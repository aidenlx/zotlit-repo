delete from collectionItems where collectionID in (select value from json_each(:collectionIDs))
