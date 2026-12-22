insert or replace into deletedCollections (collectionID, dateDeleted)
select value, cast(:writtenAt as text) from json_each(:collectionIDs)
