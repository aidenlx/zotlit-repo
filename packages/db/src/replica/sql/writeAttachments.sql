insert into itemAttachments (itemID, parentItemID, linkMode, contentType, charsetID, path, syncState, lastRead, storageModTime, storageHash)
select j.value ->> 0, (select p.itemID from items as p where p.libraryID = :libraryID and p.key = j.value ->> 1),
  j.value ->> 2, j.value ->> 3, (select charsetID from charsets where charset = j.value ->> 4), j.value ->> 5, 0,
  j.value ->> 6, j.value ->> 7, j.value ->> 8
from json_each(:rows) as j
