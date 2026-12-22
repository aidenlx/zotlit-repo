delete from replicaSkipped where libraryID = :libraryID and key in (select value from json_each(:keys))
