delete from collections where collectionID in (select value from json_each(:collectionIDs))
