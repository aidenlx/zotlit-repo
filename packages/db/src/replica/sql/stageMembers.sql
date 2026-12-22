insert into replicaBuildMembers (itemID, collectionID)
select j.value ->> 0, c.collectionID from json_each(:rows) as j
cross join collections as c on c.libraryID = :libraryID and c.key = j.value ->> 1
