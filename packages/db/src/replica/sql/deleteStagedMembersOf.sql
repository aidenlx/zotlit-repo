delete from replicaBuildMembers where collectionID in (select value from json_each(:collectionIDs))
